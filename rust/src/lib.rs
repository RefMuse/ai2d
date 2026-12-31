//! AI2D 0.4 reader. Bounds and content hashes do not identify a publisher.
#![forbid(unsafe_code)]
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
pub type Check<T> = Result<T, String>;
pub const MAX: usize = 176_000_000;
const MAGIC: &[u8; 8] = b"AI2D\x04\r\n\x1a";
pub const TYPES: [&str; 7] = ["", "M5P3-5", "M5P3-4", "HA16", "HRA6", "HAPX", "RGBA"];
const ROLES: [&[u8; 4]; 7] = [
    b"    ", b"M5P3", b"M5P3", b"HA16", b"HRA6", b"HAPX", b"RGBA",
];
macro_rules! check {
    ($ok:expr,$e:expr) => {
        if !($ok) {
            return Err($e.into());
        }
    };
}
pub mod edit;
pub mod ha;
mod legacy;
mod m5;
mod owner;
pub use legacy::decode_with_raster;
fn u16le(b: &[u8], i: usize) -> usize {
    u16::from_le_bytes([b[i], b[i + 1]]) as usize
}
fn word(b: &[u8], i: usize) -> usize {
    u32::from_le_bytes(b[i..i + 4].try_into().unwrap()) as usize
}
fn hash(b: &[u8]) -> [u8; 32] {
    Sha256::digest(b).into()
}
#[derive(Clone, Debug)]
pub struct Section {
    pub offset: usize,
    pub size: usize,
    pub digest: [u8; 32],
}
#[derive(Clone, Debug)]
pub struct Header {
    pub w: usize,
    pub h: usize,
    pub kind: usize,
    pub roles: Vec<String>,
    pub parts: Vec<Section>,
    pub mask: [u8; 32],
    pub end: usize,
}
pub struct Decoded {
    pub header: Header,
    pub raw: Vec<u8>,
    pub owner: Option<Vec<u8>>,
    pub bits: [u8; 2],
    pub calibration: Option<(f64, f64)>,
}
fn layout(b: &[u8], len: usize) -> Check<usize> {
    check!(
        b.len() >= 96 && len <= MAX && &b[..8] == MAGIC && word(b, 8) == len,
        "version or length"
    );
    let end = word(b, 12);
    let (w, h, t, n, k) = (
        u16le(b, 16),
        u16le(b, 18),
        b[20],
        b[21] as usize,
        b[22] as usize,
    );
    check!(
        (1..=6).contains(&t) && (1..=4096).contains(&w) && (1..=4096).contains(&h),
        "profile"
    );
    check!(
        k <= 60
            && n == 1 + usize::from(k > 0)
            && b[23..32] == [0; 9]
            && end == 96 + n * 48 + k * 64
            && end < len,
        "directory extent"
    );
    check!(
        match t {
            1 | 2 => w == 2048 && h == 2048,
            3..=5 => w.min(h) >= 64,
            _ => true,
        },
        "dimensions"
    );
    Ok(end)
}
/// Only the directory is authenticated against its embedded digest here.
pub fn directory(b: &[u8], len: usize) -> Check<Header> {
    let end = layout(b, len)?;
    check!(b.len() >= end, "short directory");
    let mut sha = Sha256::new();
    sha.update(&b[..32]);
    sha.update(&b[64..end]);
    check!(sha.finalize()[..] == b[32..64], "header digest");
    let (w, h, t, n, k) = (
        u16le(b, 16),
        u16le(b, 18),
        b[20] as usize,
        b[21] as usize,
        b[22] as usize,
    );
    let mask = b[64..96].try_into().unwrap();
    check!(k > 0 || mask == [0u8; 32], "unbound owner");
    let mut pos = end;
    let mut parts = Vec::new();
    let mut roles = Vec::new();
    for i in 0..n {
        let r = &b[96 + i * 48..];
        check!(
            &r[..4] == if i == 0 { ROLES[t] } else { b"A2Q1" }
                && word(r, 4) == pos
                && word(r, 12) == 0,
            "block binding"
        );
        let size = word(r, 8);
        check!(size <= len - pos, "block overrun");
        check!(
            if i > 0 {
                (11..=2 * w * h + 65536).contains(&size)
            } else {
                match t {
                    1 | 2 => (512..=4_000_000).contains(&size),
                    3..=5 => (81..=136_008_272).contains(&size),
                    _ => size == 4 * w * h,
                }
            },
            "size"
        );
        parts.push(Section {
            offset: pos,
            size,
            digest: r[16..48].try_into().unwrap(),
        });
        pos += size;
    }
    check!(pos == len, "trailing bytes");
    for j in 0..k {
        let r = &b[96 + n * 48 + j * 64..];
        let l = r[1] as usize;
        check!(
            r[0] as usize == j + 1
                && (1..=60).contains(&l)
                && u16le(r, 2) == 0
                && r[4 + l..64].iter().all(|x| *x == 0),
            "label"
        );
        let label = String::from_utf8(r[4..4 + l].to_vec()).map_err(|_| "label UTF8")?;
        check!(
            label
                .chars()
                .enumerate()
                .all(|(j, c)| c.is_ascii_alphanumeric()
                    || matches!(c,'\u{3400}'..='\u{4dbf}'|'\u{4e00}'..='\u{9fff}')
                    || (j > 0 && "._ -".contains(c))),
            "label syntax"
        );
        check!(!roles.contains(&label), "duplicate role");
        roles.push(label);
    }
    Ok(Header {
        w,
        h,
        kind: t,
        roles,
        parts,
        mask,
        end,
    })
}
fn io(e: std::io::Error) -> String {
    e.to_string()
}
pub fn peek(path: &Path) -> Check<Header> {
    let mut f = std::fs::File::open(path).map_err(io)?;
    let size = usize::try_from(f.metadata().map_err(io)?.len()).map_err(|_| "size")?;
    let mut data = vec![0; 96];
    f.read_exact(&mut data).map_err(io)?;
    if &data[..8] != MAGIC {
        f.seek(SeekFrom::Start(0)).map_err(io)?;
        data.clear();
        f.take(65537).read_to_end(&mut data).map_err(io)?;
        return legacy::peek(&data, size);
    }
    let n = layout(&data, size)?;
    data.resize(n, 0);
    f.read_exact(&mut data[96..]).map_err(io)?;
    directory(&data, size)
}
pub fn read(path: &Path) -> Check<Vec<u8>> {
    let f = std::fs::File::open(path).map_err(io)?;
    let size = f.metadata().map_err(io)?.len();
    check!((1..=MAX as u64).contains(&size), "file limit");
    let mut b = Vec::with_capacity(size as usize);
    f.take(size + 1).read_to_end(&mut b).map_err(io)?;
    check!(b.len() as u64 == size, "input changed");
    Ok(b)
}
pub fn decode(b: &[u8]) -> Check<Decoded> {
    if !b.starts_with(MAGIC) {
        return legacy::decode_with_raster(b, legacy::png_raster);
    }
    let h = directory(b, b.len())?;
    let (w, y, k) = (h.w, h.h, h.roles.len());
    let mut chunks = Vec::new();
    for s in &h.parts {
        let p = &b[s.offset..s.offset + s.size];
        check!(hash(p) == s.digest, "block hash");
        chunks.push(p);
    }
    let mask = if k > 0 {
        let o = owner::decode(chunks[1], w, y, k)?;
        check!(hash(&o) == h.mask, "owner digest");
        let mut seen = [false; 61];
        for &v in &o {
            seen[v as usize] = true;
        }
        check!(seen[1..=k].iter().all(|v| *v), "unused ID");
        Some(o)
    } else {
        None
    };
    let mut bits = [16, 8];
    let mut calibration = None;
    let p = chunks[0];
    let raw = match h.kind {
        1 | 2 => {
            check!(
                p[479] == if h.kind == 1 { 0 } else { 4 },
                "profile selector"
            );
            m5::decode(p)?
        }
        3..=5 => {
            let (d, _) = ha::directory(p, p.len())?;
            check!(d.w == w && d.h == y, "inner dimensions");
            let exp = match h.kind {
                3 => ("HA16", 4),
                4 => ("HRA", 6),
                _ => ("APX", d.ao_bits),
            };
            check!((d.profile.as_str(), d.res_bits) == exp, "inner precision");
            let img = ha::decode(p)?;
            bits = [d.h_bits, d.ao_bits];
            calibration = d.scale_m.zip(d.offset_m);
            let mut v = Vec::with_capacity(w * y * 4);
            for x in img.height.iter().chain(&img.ao) {
                v.extend_from_slice(&x.to_le_bytes());
            }
            v
        }
        _ => {
            if let Some(o) = &mask {
                check!(
                    !o.iter()
                        .zip(p.chunks_exact(4))
                        .any(|(id, pix)| *id != 0 && pix[3] == 0),
                    "transparent ownership"
                );
            }
            p.to_vec()
        }
    };
    Ok(Decoded {
        header: h,
        raw,
        owner: mask,
        bits,
        calibration,
    })
}
