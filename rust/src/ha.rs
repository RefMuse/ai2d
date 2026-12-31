//! Reference scalar, no FFI, no WASM, no network. Reads the two-plane A2HA envelope.
//! The AO field cannot change signed displacement. Normalized coordinates wrap.
#![forbid(unsafe_code)]
use serde::Deserialize;
use sha2::{Digest, Sha256};
pub type Check<T> = Result<T, String>;
macro_rules! guard {
    ($cond:expr,$why:expr) => {
        if !($cond) {
            return Err($why.into());
        }
    };
}

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Header {
    pub schema: String,
    pub profile: String,
    pub w: usize,
    pub h: usize,
    pub units: String,
    pub offset_m: Option<f64>,
    pub scale_m: Option<f64>,
    pub seam: String,
    pub h_bits: u8,
    pub ao_bits: u8,
    pub res_bits: u8,
    pub height_sha256: String,
    pub ao_sha256: String,
    pub weights: [i16; 21],
    pub lut: Vec<i32>,
    pub planes: [Vec<usize>; 2],
    pub kernel: String,
    pub encoding: String,
}
pub struct Image {
    pub meta: Header,
    pub height: Vec<u16>,
    pub ao: Vec<u16>,
}
pub fn digest(x: &[u8]) -> String {
    hex::encode(Sha256::digest(x))
}
fn plane_digest(x: &[u16]) -> String {
    let mut d = Sha256::new();
    let mut buf = [0u8; 4096];
    for block in x.chunks(2048) {
        for (&pix, dst) in block.iter().zip(buf.chunks_exact_mut(2)) {
            dst.copy_from_slice(&pix.to_le_bytes());
        }
        d.update(&buf[..block.len() * 2]);
    }
    hex::encode(d.finalize())
}
fn word(x: &[u8]) -> u32 {
    u32::from_le_bytes(x[..4].try_into().unwrap())
}
/// Pass only the prefix and JSON header. Caller supplies asset size separately.
pub fn directory(bytes: &[u8], size: usize) -> Check<(Header, usize)> {
    guard!(
        bytes.len() >= 80 && bytes[..8] == *b"A2HA\x01\r\n\x1a",
        "magic"
    );
    let n = word(&bytes[8..]) as usize;
    let z = word(&bytes[12..]) as usize;
    guard!(
        (1..=8192).contains(&n)
            && (1..=136000000).contains(&z)
            && 80 + n <= bytes.len()
            && 80 + n + z == size,
        "extent"
    );
    let head = &bytes[80..80 + n];
    guard!(
        Sha256::digest(head)[..] == bytes[16..48]
            && head.iter().filter(|x| **x == b':').count() == 18,
        "metadata integrity"
    );
    let d: Header = serde_json::from_slice(head).map_err(|e| e.to_string())?;
    guard!(
        d.schema == "ha_map_v1"
            && d.units == "m"
            && d.seam == "repeat"
            && d.kernel == "h6q14"
            && d.encoding == "ans12x4",
        "identity"
    );
    guard!(
        (64..=4096).contains(&d.w)
            && (64..=4096).contains(&d.h)
            && matches!(d.h_bits, 8 | 16)
            && matches!(d.ao_bits, 8 | 16),
        "geometry"
    );
    for s in [&d.height_sha256, &d.ao_sha256] {
        guard!(
            s.len() == 64
                && s.bytes()
                    .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v)),
            "digest"
        );
    }
    match (d.scale_m, d.offset_m) {
        (None, None) => {}
        (Some(s), Some(o)) if s > 0. && s <= 100. && o.abs() <= 100. => {}
        _ => return Err("metres".into()),
    }
    guard!(
        d.weights.iter().map(|&x| i32::from(x).abs()).sum::<i32>() <= 120000,
        "weights"
    );
    let t = d.res_bits;
    if d.profile == "APX" {
        guard!(t == d.ao_bits && d.lut.is_empty(), "apx");
    } else {
        guard!(
            (d.profile == "HA16" && d.h_bits == 8 && matches!(t, 4 | 5))
                || (d.profile == "HRA" && (5..=8).contains(&t)),
            "fields"
        );
        let m = (1i32 << d.ao_bits) - 1;
        guard!(
            d.lut.contains(&0)
                && d.lut.len() <= 1usize << t
                && d.lut.iter().all(|v| (-m..=m).contains(v))
                && d.lut.windows(2).all(|w| w[0] < w[1]),
            "compander"
        );
    }
    let mut total = 0;
    for (row, dep) in d.planes.iter().zip([d.h_bits, t]) {
        guard!(
            row.len() == 1 + (dep as usize).div_ceil(8) && row[0] <= 5,
            "predictor"
        );
        for &size in &row[1..] {
            guard!((528..=528 + 2 * d.w * d.h).contains(&size), "plane length");
            total += size;
        }
    }
    guard!(total == z, "sum");
    Ok((d, n + 80))
}
const L: u32 = 1 << 23;
fn entropy(src: &[u8], p: &mut [u16], shift: usize, tab: &mut [u32; 4096]) -> Check<()> {
    let mut index = 0;
    for i in 0..256 {
        let f = (src[i * 2] as usize) | ((src[i * 2 + 1] as usize) << 8);
        guard!(index + f <= 4096, "frequency");
        for j in 0..f {
            tab[index] = (i | ((f - 1) << 8) | (j << 20)) as u32;
            index += 1;
        }
    }
    guard!(index == 4096, "frequency sum");
    let mut states = [0u32; 4];
    for (lane, v) in states.iter_mut().enumerate() {
        *v = word(&src[512 + 4 * lane..]);
        guard!((L..0x80000000).contains(v), "ANS initial state");
    }
    let mut off = 528;
    for (i, sym) in p.iter_mut().enumerate() {
        let x = &mut states[i & 3];
        let r = tab[(*x & 4095) as usize];
        let mut next = (((r >> 8) & 4095) + 1) * (*x >> 12) + (r >> 20);
        while next < L {
            guard!(off < src.len(), "short ANS");
            next = (next << 8) | (src[off] as u32);
            off += 1;
        }
        *x = next;
        *sym |= ((r as u16) & 255) << shift;
    }
    guard!(states == [L; 4] && off == src.len(), "ANS termination");
    Ok(())
}
fn signed(v: i32) -> i32 {
    (v >> 1) ^ -(v & 1)
}
fn plane(
    next: &mut &[u8],
    w: usize,
    h: usize,
    bits: u8,
    row: &[usize],
    tab: &mut [u32; 4096],
) -> Check<Vec<u16>> {
    let mut plane = vec![0u16; w * h];
    for (j, &len) in row[1..].iter().enumerate() {
        let (slice, rest) = next.split_at(len);
        entropy(slice, &mut plane, 8 * j, tab)?;
        *next = rest;
    }
    let mask = (1i32 << bits) - 1;
    for y in 0..h {
        let mut left = 0;
        let mut corner = 0;
        for x in 0..w {
            let i = y * w + x;
            let code = i32::from(plane[i]);
            guard!(code <= mask, "excess code");
            if row[0] == 0 {
                continue;
            }
            let top = if y > 0 { i32::from(plane[i - w]) } else { 0 };
            let pred = match row[0] {
                1 => left + top - corner,
                2 => (left + top - corner).clamp(top.min(left), top.max(left)),
                3 => top,
                4 => left,
                5 => (left + top + 1) >> 1,
                _ => unreachable!(),
            };
            left = (pred + signed(code)) & mask;
            plane[i] = left as u16;
            corner = top;
        }
    }
    Ok(plane)
}
pub fn decode(bytes: &[u8]) -> Check<Image> {
    let (d, start) = directory(bytes, bytes.len())?;
    let mut body = &bytes[start..];
    guard!(Sha256::digest(body)[..] == bytes[48..80], "payload");
    let (w, h) = (d.w, d.h);
    let mut tab = [0u32; 4096];
    let heights = plane(&mut body, w, h, d.h_bits, &d.planes[0], &mut tab)?;
    let mut ao = plane(&mut body, w, h, d.res_bits, &d.planes[1], &mut tab)?;
    guard!(
        body.is_empty() && plane_digest(&heights) == d.height_sha256,
        "height digest"
    );
    let read = |idx: usize| (i32::from(heights[idx]) << 4) >> (d.h_bits - 8);
    let c = d.weights.map(i32::from);
    let mask = (1 << d.ao_bits) - 1;
    for y in 0..h {
        for x in 0..w {
            let ix = y * w + x;
            let v = read(ix);
            let mut sum = 8192 + 4096 * c[0] + v * c[1] + ((v * v) >> 12) * c[2];
            for j in 0..6 {
                let k = 1 << j;
                let vector = [
                    read(((y + h - k) % h) * w + x) - v,
                    read(((y + k) % h) * w + x) - v,
                    read(y * w + (x + w - k) % w) - v,
                    read(y * w + (x + k) % w) - v,
                ];
                let lap = vector.iter().sum::<i32>();
                let pos = vector.iter().map(|&z| z.max(0)).sum::<i32>();
                let peak = vector.iter().copied().max().unwrap().max(0);
                sum += lap * c[3 + j * 3] + pos * c[4 + j * 3] + peak * c[5 + j * 3];
            }
            let base = (sum >> 14).clamp(0, 255) * (mask / 255);
            let code = ao[ix];
            ao[ix] = if d.profile == "APX" {
                (base + signed(code.into())) & mask
            } else {
                (base + *d.lut.get(code as usize).ok_or("code index")?).clamp(0, mask)
            } as u16;
        }
    }
    guard!(plane_digest(&ao) == d.ao_sha256, "AO digest");
    Ok(Image {
        meta: d,
        height: heights,
        ao,
    })
}
impl Image {
    /// The cage consumes only signed metres from the height plane. None prohibits geometry edits.
    pub fn sample_grid(&self, u: u32, v: u32, den: u32) -> Option<f64> {
        if den == 0 {
            return None;
        }
        let x = ((u % den) as u64 * self.meta.w as u64 / den as u64) as usize;
        let y = ((v % den) as u64 * self.meta.h as u64 / den as u64) as usize;
        let level = self.height[y * self.meta.w + x] as f64;
        Some(
            self.meta.offset_m?
                + self.meta.scale_m? * level / ((1u32 << self.meta.h_bits) - 1) as f64,
        )
    }
}
