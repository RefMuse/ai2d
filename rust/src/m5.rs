#![forbid(unsafe_code)]
// Independent decoder of the locked M5P3 profile, no FFI. sha2 is for integrity only.
use sha2::{Digest, Sha256};
use std::{mem::size_of, thread, time::Instant};
const W: usize = 2048;
const N: usize = W * W;
const M: usize = W - 1;
const LOW: u32 = 1 << 23;
type R<T> = Result<T, &'static str>;
type Row = [u8; W];
type Alt = [u16; W];
type D = [i32; W];
macro_rules! ensure {
    ($t:expr,$e:expr) => {
        if !($t) {
            return Err($e);
        }
    };
}
fn le(b: &[u8], i: usize) -> usize {
    u16::from_le_bytes([b[i], b[i + 1]]) as usize
}
fn word(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes(b[i..i + 4].try_into().unwrap())
}
fn i8x(b: u8) -> i32 {
    b as i8 as i32
}
fn sp(b: &[u8], i: usize) -> i32 {
    b[i] as i32 + (b[i + 1] as i32) * 256 + i8x(b[i + 2]) * 65536
}
fn sat(v: i32) -> u8 {
    v.clamp(0, 255) as u8
}
fn hex(d: &[u8]) -> String {
    d.iter().map(|b| format!("{b:02x}")).collect()
}
fn parse(p: &[u8]) -> R<usize> {
    ensure!(
        p.len() >= 512
            && p.len() <= 4_000_000
            && p[0..4] == *b"M5P3"
            && le(p, 4) == 512
            && le(p, 6) == W,
        "header"
    );
    ensure!(
        (1..=3).contains(&p[15])
            && p[57] < 64
            && (le(p, 58) == 0
                || (p[476] == 2
                    && p[58] & 192 == 128
                    && p[58] & 63 != 0
                    && (0..2).all(
                        |j| ((p[59] >> (4 * j)) & 15 != 0) == (p[57] & p[58] & (1 << j) != 0)
                    )))
            && (1..=720).contains(&le(p, 52))
            && (1..=720).contains(&le(p, 54))
            && word(p, 60) as usize == p.len(),
        "frame"
    );
    ensure!(
        p[367] == 0 && p[474] <= 32 && p[475] <= 1 && matches!(p[479], 0 | 4),
        "profile"
    );
    if p[479] == 4 {
        ensure!(
            p[56] == 0 && ((p[57] | p[58]) & 46) == 0 && p[176..208] == p[208..240],
            "physical flags"
        );
        for range in [106..112, 128..176, 304..400, 465..474] {
            ensure!(p[range].iter().all(|&v| v == 0), "physical fields");
        }
    }
    if p[476] == 1 {
        ensure!(p[106..112] == [0; 6] && p[477..479] == [0; 2], "unused");
    } else {
        ensure!(
            p[476] == 2 && p[477] <= 16 && matches!(p[478], 0 | 1 | 2 | 4),
            "footprint"
        );
        for i in 0..6 {
            ensure!(
                i8x(p[106 + i]).abs() <= 96 && (i % 3 < p[15] as usize || p[106 + i] == 0),
                "contrast"
            );
        }
    }
    let mut pos = 512;
    let mut mem = 0;
    for j in 0..7 {
        let n = if j < 6 {
            ensure!((6..=10).contains(&p[9 + j]), "dimension");
            1usize << (2 * p[9 + j])
        } else {
            word(p, 44) as usize
        };
        let len = word(p, 16 + 4 * j) as usize;
        if p[479] == 4 && matches!(j, 1 | 2 | 3 | 5) {
            ensure!(len == 0 && p[9 + j] == 6, "physical layout");
            mem += n;
            continue;
        }
        ensure!(
            (1..=1_048_576).contains(&n)
                && (528..=528 + 2 * n).contains(&len)
                && pos + len <= p.len(),
            "plane"
        );
        pos += len;
        mem += n;
    }
    ensure!(pos == p.len() && mem <= 3_600_000, "budget");
    ensure!(
        (0..21)
            .map(|k| (le(p, 64 + 2 * k) as i16 as i32).abs())
            .sum::<i32>()
            <= 120000,
        "horizon"
    );
    ensure!(p[462..471].iter().all(|v| i8x(*v).abs() <= 64), "tone");
    for j in 0..16 {
        let (a, b, c, d) = (
            p[176 + j] as i32,
            p[192 + j] as i32,
            p[208 + j] as i32,
            p[224 + j] as i32,
        );
        if (j & 3) < p[15] as usize {
            ensure!(
                (1..=63).contains(&(a + b)) && (1..=63).contains(&(c + d)) && a * d == b * c,
                "mixture"
            );
        } else {
            ensure!(a + b + c + d == 0, "unused");
        }
        ensure!(
            i8x(p[256 + j]).abs() <= 70
                && i8x(p[272 + j]).abs()
                    <= (if p[476] == 2 && (j & 3) < p[15] as usize {
                        96
                    } else {
                        0
                    })
                && i8x(p[288 + j]).abs() <= 28,
            "surface"
        );
    }
    for i in 0..9 {
        ensure!(
            sp(p, 340 + 3 * i).abs() <= N as i32 && word(p, 304 + 4 * i) <= 255 * N as u32,
            "palette"
        );
    }
    let mut val = Sha256::new();
    val.update(&p[..480]);
    val.update(&p[512..]);
    ensure!(val.finalize()[..] == p[480..512], "digest");
    Ok(mem)
}
fn ans(b: &[u8], out: &mut [u8], tab: &mut [u32; 4096]) -> R<()> {
    let mut pos = 0;
    for i in 0..256 {
        let f = le(b, i * 2);
        ensure!(pos + f <= 4096, "freq");
        for j in 0..f {
            tab[pos] = (i | ((f - 1) << 8) | (j << 20)) as u32;
            pos += 1;
        }
    }
    ensure!(pos == 4096, "hist");
    let mut x = [0; 4];
    for (i, a) in x.iter_mut().enumerate() {
        *a = word(b, 512 + 4 * i);
        ensure!((LOW..0x80000000).contains(a), "state");
    }
    pos = 528;
    for (i, k) in out.iter_mut().enumerate() {
        let s = x[i & 3];
        let e = tab[(s & 4095) as usize];
        *k = e as u8;
        let mut r = (((e >> 8) & 4095) + 1) * (s >> 12) + (e >> 20);
        while r < LOW {
            ensure!(pos < b.len(), "entropy");
            r = (r << 8) | b[pos] as u32;
            pos += 1;
        }
        x[i & 3] = r;
    }
    ensure!(pos == b.len() && x == [LOW; 4], "end");
    Ok(())
}
struct Atlas {
    planes: [Vec<u8>; 7],
    idx: Vec<u32>,
    inv: Vec<i32>,
    co: [i32; 21],
    table: Vec<u32>,
    dither: [[i32; 3]; 3],
}
impl Atlas {
    fn new(p: &[u8]) -> R<Self> {
        let mem = parse(p)?;
        let bytes =
            mem + 2 * size_of::<Lane>() + 4096 * 4 + 8192 * 4 + 4 * (W + 1) + size_of::<Self>();
        ensure!(bytes <= 4_000_000, "workspace");
        let mut inv = vec![0i32; 8192];
        let mut z = 32512i64;
        for (i, k) in inv.iter_mut().enumerate() {
            while (2 * z - 1) * (2 * z - 1) * (65536 + i as i64 * 128) > 4i64 * 8323072 * 8323072 {
                z -= 1;
            }
            *k = z as i32;
        }
        let planes = std::array::from_fn(|j| {
            vec![
                0;
                if j == 6 {
                    word(p, 44) as usize
                } else {
                    1usize << (p[9 + j] * 2)
                }
            ]
        });
        let co = std::array::from_fn(|k| le(p, 64 + k * 2) as i16 as i32);
        let dither = std::array::from_fn(|z| std::array::from_fn(|j| sp(p, 340 + j * 9 + 3 * z)));
        Ok(Self {
            planes,
            idx: vec![0u32; W + 1],
            inv,
            co,
            table: vec![0; 4096],
            dither,
        })
    }
    fn load(&mut self, p: &[u8]) -> R<()> {
        parse(p)?;
        let mut pos = 512;
        for (j, dst) in self.planes.iter_mut().enumerate() {
            let n = word(p, 16 + 4 * j) as usize;
            if n == 0 {
                continue;
            }
            ans(
                &p[pos..pos + n],
                dst,
                self.table.as_mut_slice().try_into().unwrap(),
            )?;
            pos += n;
            if j < 6 && (p[58] & (1 << j)) != 0 {
                let w = 1usize << p[9 + j];
                let weighted = p[57] & (1 << j) != 0;
                let step = if j < 2 { (p[59] >> (4 * j)) & 15 } else { 0 };
                let mut top: Option<&[u8]> = None;
                for row in dst.chunks_exact_mut(w) {
                    let mut left = 0i32;
                    let mut ul = 0i32;
                    for (i, r) in row.iter_mut().enumerate() {
                        let u = top.map_or(0, |q| q[i] as i32);
                        let a = if weighted {
                            let ur = top.and_then(|q| q.get(i + 1)).copied().unwrap_or(0) as i32;
                            if j == 0 {
                                (5 * left + 4 * u - 2 * ul + ur + 4) >> 3
                            } else {
                                (2 * left + u + ur + 2) >> 2
                            }
                        } else {
                            left + u - ul.clamp(left.min(u), left.max(u))
                        };
                        *r = r.wrapping_add(a as u8);
                        left = *r as i32;
                        ul = u;
                    }
                    top = Some(row);
                }
                if step > 1 {
                    let high = 255 / step;
                    ensure!(dst.iter().all(|&v| v <= high), "macro step");
                    for v in &mut *dst {
                        *v *= step;
                    }
                }
            } else if j < 6 && (p[57] & (1 << j)) != 0 {
                let w = 1 << p[9 + j];
                let mut prev: Option<&mut [u8]> = None;
                for row in dst.chunks_exact_mut(w) {
                    let mut left = 0u8;
                    for x in row.iter_mut() {
                        left = left.wrapping_add(*x);
                        *x = left;
                    }
                    if let Some(top) = prev {
                        for (a, b) in row.iter_mut().zip(top) {
                            *a = a.wrapping_add(*b);
                        }
                    }
                    prev = Some(row);
                }
            }
            if j == 4 || j == 5 {
                ensure!(dst.iter().all(|q| *q <= 127), "envelope");
            }
        }
        let t = &self.planes[6];
        let mut q = 0;
        for y in 0..W {
            self.idx[y] = q as u32;
            let mut x = 0;
            let mut prev = 99;
            while x < W {
                ensure!(q < t.len(), "tag");
                let mut a = t[q] as usize;
                q += 1;
                if a >= 128 {
                    ensure!(q < t.len() && t[q] != 0, "tag");
                    a = (a & 127) + 128 * t[q] as usize;
                    q += 1;
                }
                ensure!((a & 3) < p[15] as usize && (a & 7) != prev, "owner");
                x += 1 + (a >> 3);
                ensure!(x <= W, "run");
                prev = a & 7;
            }
        }
        ensure!(q == t.len(), "mask");
        self.idx[W] = q as u32;
        Ok(())
    }
    fn label(&self, y: usize, dst: &mut Row) {
        let t = &self.planes[6];
        let mut q = self.idx[y] as usize;
        let mut x = 0;
        while q < self.idx[y + 1] as usize {
            let mut a = t[q] as usize;
            q += 1;
            if a >= 128 {
                a = (a & 127) + 128 * t[q] as usize;
                q += 1;
            }
            let end = x + 1 + (a >> 3);
            dst[x..end].fill((a & 7) as u8);
            x = end;
        }
    }
}

#[inline(always)]
fn phase(a: i32, b: i32, c: i32, d: i32, e: i32, f: i32) -> u8 {
    sat((4 * a - 17 * b + 114 * c + 35 * d - 9 * e + f + 64) >> 7)
}
fn xsharp(row: &[u8], dst: &mut Row) {
    for (x, pair) in dst.chunks_exact_mut(2).enumerate() {
        let a = row[(x + 1021) & 1023] as i32;
        let b = row[(x + 1022) & 1023] as i32;
        let c = row[(x + 1023) & 1023] as i32;
        let d = row[x] as i32;
        let e = row[(x + 1) & 1023] as i32;
        let f = row[(x + 2) & 1023] as i32;
        let g = row[(x + 3) & 1023] as i32;
        pair[0] = phase(f, e, d, c, b, a);
        pair[1] = phase(b, c, d, e, f, g);
    }
}
fn sharp(s: &[u8], buf: &mut [[u8; W]; 8], out: &mut Row, y: usize, first: bool) {
    let k = if y & 1 != 0 { 1i32 } else { -1 };
    let idx: [usize; 6] =
        std::array::from_fn(|i| ((y / 2) as i32 + (i as i32 - 2) * k) as usize & 1023);
    for (i, t) in idx.iter().enumerate() {
        if first || i == 5 {
            xsharp(&s[t * 1024..t * 1024 + 1024], &mut buf[t & 7]);
        }
    }
    let [a, b, c, d, e, f] = idx.map(|i| &buf[i & 7]);
    for x in 0..W {
        out[x] = phase(
            a[x] as i32,
            b[x] as i32,
            c[x] as i32,
            d[x] as i32,
            e[x] as i32,
            f[x] as i32,
        );
    }
}
fn horizontal<const S: usize>(src: &[u8], out: &mut Row) {
    for x in 0..W / S {
        let a = src[x] as usize;
        let b = src[(x + 1) & (W / S - 1)] as usize;
        for j in 0..S {
            let t = j * 2 + 1;
            out[(x * S + S / 2 + j) & M] = ((a * (2 * S - t) + b * t + S) / (2 * S)) as u8;
        }
    }
}
fn bilinear<const S: usize>(src: &[u8], rows: &mut [Row; 2], out: &mut Row, y: usize, first: bool) {
    let k = (y + W - S / 2) & M;
    let q = k / S;
    let w = W / S;
    let l = (k % S) * 2 + 1;
    let t = (q + 1) & (w - 1);
    if first {
        horizontal::<S>(&src[q * w..q * w + w], &mut rows[q & 1]);
    }
    if first || l == 1 {
        horizontal::<S>(&src[t * w..t * w + w], &mut rows[t & 1]);
    }
    let a = &rows[q & 1];
    let b = &rows[t & 1];
    for i in 0..W {
        out[i] = ((a[i] as u16 * (2 * S - l) as u16 + b[i] as u16 * l as u16 + S as u16)
            / (2 * S) as u16) as u8;
    }
}
const P: usize = W + 8;
type Line = [i16; P];
struct Lane {
    ring: [Line; 16],
    temp: Line,
    a: D,
    b: D,
    zoom: [[Row; 8]; 2],
    rows: [[Row; 2]; 6],
    m: [Row; 6],
    labels: [Row; 4],
}
fn white(row: &mut Line, seed: u32, y: usize, spike: i32) {
    let base = seed.wrapping_add((y * W) as u32);
    for x in 0..W {
        let mut a = base.wrapping_add(x as u32);
        a = (a ^ (a >> 16)).wrapping_mul(0x7feb352d);
        a = (a ^ (a >> 15)).wrapping_mul(0x846ca68b);
        a ^= a >> 16;
        let b = a.to_le_bytes();
        let t = if b[0] >= 238 { 193 } else { -15 };
        row[x + 4] = b[0] as i16 + b[1] as i16 + b[2] as i16 + b[3] as i16 - 510
            + ((t * spike + 16) >> 5) as i16;
    }
    row.copy_within(W..W + 4, 0);
    row.copy_within(4..8, W + 4);
}
#[inline]
fn filter<const I: usize>(v: &Line, a: &mut D, b: &mut D, ka: i32, kb: i32) {
    if ka == 0 && kb == 0 {
        return;
    }
    for x in 0..W {
        let mut t = v[x + 4 - I];
        if I != 0 {
            t = t.wrapping_add(v[x + 4 + I]);
        }
        a[x] = a[x].wrapping_add(ka.wrapping_mul(t as i32));
        b[x] = b[x].wrapping_add(kb.wrapping_mul(t as i32));
    }
}
impl Lane {
    fn bases(&mut self, y: usize, first: bool, a: &Atlas, p: &[u8]) {
        for j in 0..6 {
            let s = &a.planes[j];
            let d = p[9 + j];
            let row = &mut self.rows[j];
            let out = &mut self.m[j];
            match d {
                10 if p[475] != 0 && j < 2 => sharp(s, &mut self.zoom[j], out, y, first),
                10 => bilinear::<2>(s, row, out, y, first),
                9 => bilinear::<4>(s, row, out, y, first),
                8 => bilinear::<8>(s, row, out, y, first),
                7 => bilinear::<16>(s, row, out, y, first),
                _ => bilinear::<32>(s, row, out, y, first),
            }
        }
    }
    fn band(&mut self, y: usize, p: &[u8]) {
        self.a.fill(0);
        self.b.fill(0);
        for j in 0..5 {
            let u = &self.ring[(y + 16 - j) & 15];
            let d = &self.ring[(y + j) & 15];
            if j == 0 {
                self.temp.copy_from_slice(u)
            } else {
                for n in 0..P {
                    self.temp[n] = u[n].wrapping_add(d[n]);
                }
            }
            macro_rules! orbit {
                ($dx:literal) => {{
                    let l = j.max($dx);
                    let i = (l * (l + 1)) / 2 + j.min($dx);
                    filter::<$dx>(
                        &self.temp,
                        &mut self.a,
                        &mut self.b,
                        i8x(p[432 + i]),
                        i8x(p[447 + i]),
                    );
                }};
            }
            orbit!(0);
            orbit!(1);
            orbit!(2);
            orbit!(3);
            orbit!(4);
        }
    }
}
#[derive(Clone, Copy, Default)]
struct Param {
    h: i32,
    g: i32,
    r: i32,
    b: i32,
    ah: i32,
    bh: i32,
    ag: i32,
    bg: i32,
    base: i32,
    rs: i32,
    tuft: i32,
    mid: i32,
    gain: i32,
    dark: i32,
    bright: i32,
    cr: i32,
    cb: i32,
    mu: i32,
    bias: [i32; 3],
}
#[inline(always)]
fn skew(x: i32, w: i32) -> i32 {
    let t = (x.wrapping_add(64) >> 7).clamp(-510, 510);
    t.wrapping_add((t.abs() - 44).wrapping_mul(w).wrapping_add(32) >> 6)
        .clamp(-510, 510)
}
#[inline(always)]
fn tune(v: i32, bias: i32, r: i32) -> u8 {
    sat(v.clamp(0, 255) + (bias > r) as i32 - (bias < r.wrapping_neg()) as i32)
}
fn field(
    p: &[u8],
    atlas: &Atlas,
    first: usize,
    hh: &mut [Alt],
    rr: &mut [Row],
    gg: &mut [Row],
    bb: &mut [Row],
    rf: &mut [Row],
) {
    let mut t = Lane {
        ring: [[0; P]; 16],
        temp: [0; P],
        a: [0; W],
        b: [0; W],
        zoom: [[[0; W]; 8]; 2],
        rows: [[[0; W]; 2]; 6],
        m: [[0; W]; 6],
        labels: [[0; W]; 4],
    };
    let ps: [Param; 16] = std::array::from_fn(|i| {
        let q = |j: usize| i8x(p[112 + j * 16 + i]);
        let z = (i & 3).min(2);
        Param {
            h: q(0),
            g: q(1),
            r: q(2),
            b: q(3),
            ah: q(4),
            bh: q(5),
            ag: q(6),
            bg: q(7),
            base: p[240 + i] as i32,
            rs: q(9),
            tuft: q(10),
            mid: i8x(p[106 + z]),
            gain: i8x(p[109 + z]),
            dark: q(11),
            bright: i8x(p[462 + z]),
            cr: i8x(p[465 + z]),
            cb: i8x(p[468 + z]),
            mu: p[471 + z] as i32,
            bias: atlas.dither[z],
        }
    });
    let seed = word(p, 48);
    let spike = p[474] as i32;
    for y in first + W - 4..first + W + 4 {
        white(&mut t.ring[y & 15], seed, y & M, spike);
    }
    for y in first + W - 1..=first + W {
        atlas.label(y & M, &mut t.labels[y & 3]);
    }
    for (ly, h) in hh.iter_mut().enumerate() {
        let y = first + ly;
        white(&mut t.ring[(y + 4) & 15], seed, (y + 4) & M, spike);
        atlas.label((y + 1) & M, &mut t.labels[(y + 1) & 3]);
        t.bases(y, ly == 0, atlas, p);
        t.band(y, p);
        let cur = &t.labels[y & 3];
        let u = &t.labels[(y + 3) & 3];
        let d = &t.labels[(y + 1) & 3];
        let [h0, g0, r0, b0, ah, ag] = &t.m;
        let (r, g, b, rough) = (&mut rr[ly], &mut gg[ly], &mut bb[ly], &mut rf[ly]);
        let gy = i8x(p[56]);
        // Compute ownership once, in a scratch row that the spectral filter has finished using.
        // A uniform block broadcasts one material. Mixed blocks keep each pixel's actual recipe.
        let tags = &mut t.temp;
        for x in 0..W {
            let s = cur[x];
            let edge =
                (((s ^ u[x]) | (s ^ d[x]) | (s ^ cur[(x + M) & M]) | (s ^ cur[(x + 1) & M])) & 3)
                    != 0;
            tags[x] = (s + 8 * (edge as u8)) as i16;
        }
        // Signed arithmetic bounds: |mix| <= 510*63, |mix*env| <= 4,080,510.
        // All variables fit i32 under the validated packet bounds. Wrapping operations give
        // deterministic ring semantics in the hot loop; no unchecked indexing or intrinsics.
        let deferred = p[478] != 0;
        let profile = p[476];
        for block in 0..W / 16 {
            let start = block * 16;
            macro_rules! synth {
                ($same:expr) => {{
                    for x in start..start + 16 {
                        let tag = if $same { 0 } else { (tags[x] as usize) & 15 };
                        let q = ps[tag];
                        let m = skew(t.a[x], q.dark);
                        let f = skew(t.b[x], q.bright);
                        let hh0 = h0[x] as i32;
                        let hmix = m.wrapping_mul(q.ah).wrapping_add(f.wrapping_mul(q.bh));
                        let gmix = m.wrapping_mul(q.ag).wrapping_add(f.wrapping_mul(q.bg));
                        let hh1 = hh0.wrapping_add(q.h);
                        let height = (hh1 << 4)
                            .wrapping_add(hmix.wrapping_mul(ah[x] as i32).wrapping_add(128) >> 8)
                            .clamp(0, 4095);
                        h[x] = (height << 4) as u16;
                        let gm = (g0[x] as i32)
                            .wrapping_add((hh0 - 128).wrapping_mul(gy).wrapping_add(32) >> 6)
                            .wrapping_add(q.g);
                        let gf = gmix.wrapping_mul(ag[x] as i32).wrapping_add(2048) >> 12;
                        let mid = gm.wrapping_sub(q.mu).wrapping_mul(q.mid).wrapping_add(128) >> 8;
                        let gain = gf.wrapping_mul(q.gain).wrapping_add(128) >> 8;
                        let yv = gm.wrapping_add(gf).wrapping_add(mid).wrapping_add(gain);
                        let lum = yv.clamp(0, 255).wrapping_sub(q.mu);
                        let mut rank = (y * W + x) as u32;
                        rank = (rank ^ (rank >> 11)).wrapping_mul(0x9e3779b1) & (N as u32 - 1);
                        let j = (rank ^ (rank >> 11)) as i32;
                        r[x] = tune(
                            yv.wrapping_add(r0[x] as i32 - 128)
                                .wrapping_add(q.r)
                                .wrapping_add(q.cr.wrapping_mul(lum).wrapping_add(32) >> 6),
                            q.bias[0],
                            j,
                        );
                        g[x] = tune(yv, q.bias[1], j);
                        b[x] = tune(
                            yv.wrapping_add(b0[x] as i32 - 128)
                                .wrapping_add(q.b)
                                .wrapping_add(q.cb.wrapping_mul(lum).wrapping_add(32) >> 6),
                            q.bias[2],
                            j,
                        );
                        rough[x] = if deferred {
                            tag as u8
                        } else if profile == 2 {
                            sat(q.base.wrapping_add(
                                (height - 2048)
                                    .wrapping_mul(q.rs)
                                    .wrapping_add(
                                        height.wrapping_sub(hh1 << 4).wrapping_mul(q.tuft),
                                    )
                                    .wrapping_add(512)
                                    >> 10,
                            ))
                        } else {
                            sat(q.base.wrapping_add(
                                ((height >> 4) - 128).wrapping_mul(q.rs).wrapping_add(32) >> 6,
                            ))
                        };
                    }
                }};
            }
            if tags[start..start + 16] == [0i16; 16] {
                synth!(true);
            } else {
                synth!(false);
            }
        }
    }
}

type Halo = [i16; W + 64];
#[inline(always)]
fn occlude<const RADIUS: usize>(row: &Halo, u: &Alt, d: &Alt, out: &mut D, a: i32, b: i32, c: i32) {
    // The absolute upper bound per difference is 4095. Even the sum of four fits i16.
    // Widen once at the accumulate. The packet enforces L1(weights) <= 120000.
    for i in 0..W {
        let z = row[32 + i];
        let l = row[32 + i - RADIUS].wrapping_sub(z);
        let r = row[32 + i + RADIUS].wrapping_sub(z);
        let up = ((u[i] >> 4) as i16).wrapping_sub(z);
        let dn = ((d[i] >> 4) as i16).wrapping_sub(z);
        let sum = l.wrapping_add(r).wrapping_add(up.wrapping_add(dn));
        let pos = l
            .max(0)
            .wrapping_add(r.max(0))
            .wrapping_add(up.max(0).wrapping_add(dn.max(0)));
        let mx = l.max(r).max(up.max(dn)).max(0);
        out[i] = out[i]
            .wrapping_add((sum as i32).wrapping_mul(a))
            .wrapping_add((pos as i32).wrapping_mul(b))
            .wrapping_add((mx as i32).wrapping_mul(c));
    }
}
// A cross-filtered row in Q6. Keep these extra bits until subtraction:
// rounding two separately filtered heights would change gradient codes.
#[inline(always)]
fn footprint(h: &[Alt], y: usize, k: i32, out: &mut D) {
    let (v, u, d) = (&h[y], &h[(y + M) & M], &h[(y + 1) & M]);
    let center = 64 - 4 * k;
    for i in 0..W {
        let near = v[(i + M) & M] as i32 + v[(i + 1) & M] as i32 + u[i] as i32 + d[i] as i32;
        out[i] = (v[i] as i32)
            .wrapping_mul(center)
            .wrapping_add(k.wrapping_mul(near));
    }
}
#[inline(always)]
fn finish_r<const K: usize>(h: &[Alt], y: usize, pk: &[[i32; 3]; 16], row: &mut Row) {
    let (v, u, d) = (&h[y], &h[(y + W - K) & M], &h[(y + K) & M]);
    // Every tag was constructed from a validated 3-bit region and a 1-bit edge flag.
    for group in 0..W / 16 {
        let start = 16 * group;
        macro_rules! coat {
            ($same:expr) => {{
                for i in start..start + 16 {
                    let [a, b, c] = pk[if $same { 0 } else { row[i] as usize & 15 }];
                    let mean = (v[(i + W - K) & M] as i32
                        + v[(i + K) & M] as i32
                        + u[i] as i32
                        + d[i] as i32)
                        >> 2;
                    let m = v[i] as i32;
                    let r = (m - 32768)
                        .wrapping_mul(b)
                        .wrapping_add((m - mean).wrapping_mul(c))
                        .wrapping_add(8192);
                    row[i] = sat(a.wrapping_add(r >> 14));
                }
            }};
        }
        if row[start..start + 16] == [0u8; 16] {
            coat!(true);
        } else {
            coat!(false);
        }
    }
}
#[inline(always)]
fn xyz(gx: i32, gy: i32, sx: i32, sy: i32, lut: &[i32; 8192]) -> [u8; 3] {
    let a = gx.wrapping_mul(sx).wrapping_add(32768) >> 16;
    let b = gy.wrapping_mul(sy).wrapping_add(32768) >> 16;
    // Nonnegative filter weights and gain <= 720 bound the index to 8100.
    let ix = a
        .wrapping_mul(a)
        .wrapping_add(b.wrapping_mul(b))
        .wrapping_add(64)
        >> 7;
    let inv = lut[ix as usize & 8191];
    [
        (128 + (a.wrapping_mul(inv) >> 16)) as u8,
        (128 + (b.wrapping_mul(inv) >> 16)) as u8,
        (128 + (inv >> 8)) as u8,
    ]
}
fn respond(
    p: &[u8],
    atlas: &Atlas,
    h: &[Alt],
    first: usize,
    nx: &mut [Row],
    ny: &mut [Row],
    nz: &mut [Row],
    ao: &mut [Row],
    rf: &mut [Row],
) {
    let mut acc = [0i32; W];
    let mut pad = [0i16; W + 64];
    let sx = le(p, 52) as i32;
    let sy = le(p, 54) as i32;
    let c = &atlas.co;
    let lut: &[i32; 8192] = atlas
        .inv
        .as_slice()
        .try_into()
        .expect("fixed inverse table");
    let k = p[478] as usize;
    let w = p[477] as i32;
    let coat: [[i32; 3]; 16] =
        std::array::from_fn(|i| [p[240 + i] as i32, i8x(p[256 + i]), i8x(p[272 + i])]);
    let mut smooth = [[0i32; W]; 4];
    if w != 0 {
        footprint(h, (first + M) & M, w, &mut smooth[(first + 3) & 3]);
        footprint(h, first, w, &mut smooth[first & 3]);
    }
    for (ly, vis) in ao.iter_mut().enumerate() {
        let y = ly + first;
        let s = &h[y];
        for i in 0..W {
            let z = (s[i] >> 4) as i32;
            pad[i + 32] = z as i16;
            acc[i] = 8192i32
                .wrapping_add(4096i32.wrapping_mul(c[0]))
                .wrapping_add(z.wrapping_mul(c[1]))
                .wrapping_add(((z * z) >> 12).wrapping_mul(c[2]));
        }
        pad.copy_within(W..W + 32, 0);
        pad.copy_within(32..64, W + 32);
        macro_rules! term {
            ($k:literal,$r:literal) => {
                occlude::<$r>(
                    &pad,
                    &h[(y + W - $r) & M],
                    &h[(y + $r) & M],
                    &mut acc,
                    c[$k],
                    c[$k + 1],
                    c[$k + 2],
                )
            };
        }
        term!(3, 1);
        term!(6, 2);
        term!(9, 4);
        term!(12, 8);
        term!(15, 16);
        term!(18, 32);
        for i in 0..W {
            vis[i] = sat(acc[i] >> 14);
        }
        match k {
            1 => finish_r::<1>(h, y, &coat, &mut rf[ly]),
            2 => finish_r::<2>(h, y, &coat, &mut rf[ly]),
            4 => finish_r::<4>(h, y, &coat, &mut rf[ly]),
            _ => {}
        }
        let (xr, yr, zr) = (&mut nx[ly], &mut ny[ly], &mut nz[ly]);
        if w == 0 {
            let u = &h[(y + M) & M];
            let d = &h[(y + 1) & M];
            for i in 0..W {
                let gx = s[(i + M) & M] as i32 - s[(i + 1) & M] as i32;
                let gy = d[i] as i32 - u[i] as i32;
                [xr[i], yr[i], zr[i]] = xyz(gx, gy, sx, sy, lut);
            }
        } else {
            footprint(h, (y + 1) & M, w, &mut smooth[(y + 1) & 3]);
            let (c, u, d) = (&smooth[y & 3], &smooth[(y + 3) & 3], &smooth[(y + 1) & 3]);
            for i in 0..W {
                let gx = c[(i + M) & M].wrapping_sub(c[(i + 1) & M]).wrapping_add(32) >> 6;
                let gy = d[i].wrapping_sub(u[i]).wrapping_add(32) >> 6;
                [xr[i], yr[i], zr[i]] = xyz(gx, gy, sx, sy, lut);
            }
        }
    }
}
struct Job {
    p: Vec<u8>,
    atlas: Atlas,
    height: Vec<Alt>,
    channels: [Vec<Row>; 8],
}
impl Job {
    fn new(p: Vec<u8>) -> R<Self> {
        let atlas = Atlas::new(&p)?;
        Ok(Self {
            p,
            atlas,
            height: vec![[0u16; W]; W],
            channels: std::array::from_fn(|_| vec![[0u8; W]; W]),
        })
    }
    fn run(&mut self) -> R<[f64; 4]> {
        let t = Instant::now();
        self.atlas.load(&self.p)?;
        let prep = t.elapsed().as_secs_f64() * 1000.;
        let p = &self.p;
        let a = &self.atlas;
        let [r, g, b, nx, ny, nz, ao, rough] = &mut self.channels;
        let (h1, h2) = self.height.split_at_mut(W / 2);
        let (r1, r2) = r.split_at_mut(W / 2);
        let (g1, g2) = g.split_at_mut(W / 2);
        let (b1, b2) = b.split_at_mut(W / 2);
        let (v1, v2) = rough.split_at_mut(W / 2);
        let mid_v2 = &mut *v2;
        thread::scope(|s| {
            s.spawn(move || field(p, a, W / 2, h2, r2, g2, b2, mid_v2));
            field(p, a, 0, h1, r1, g1, b1, v1);
        });
        let generated = t.elapsed().as_secs_f64() * 1000.;
        let (x1, x2) = nx.split_at_mut(W / 2);
        let (y1, y2) = ny.split_at_mut(W / 2);
        let (z1, z2) = nz.split_at_mut(W / 2);
        let (a1, a2) = ao.split_at_mut(W / 2);
        let h = &self.height;
        thread::scope(|s| {
            s.spawn(move || respond(p, a, h, W / 2, x2, y2, z2, a2, v2));
            respond(p, a, h, 0, x1, y1, z1, a1, v1);
        });
        let total = t.elapsed().as_secs_f64() * 1000.;
        Ok([total, prep, generated - prep, total - generated])
    }
    fn check(&self) -> R<(String, String)> {
        let mut checker = Sha256::new();
        let mut labels = Sha256::new();
        let mut row = [0u8; 2 * W];
        let mut m = [0u8; W];
        let mut sum = [0u32; 9];
        for (y, d) in self.height.iter().enumerate() {
            for (dst, x) in row.chunks_exact_mut(2).zip(d) {
                dst.copy_from_slice(&x.to_le_bytes());
            }
            checker.update(row);
            self.atlas.label(y, &mut m);
            labels.update(m);
            for j in 0..3 {
                for (x, &v) in self.channels[j][y].iter().enumerate() {
                    sum[3 * j + (m[x] as usize & 3)] += v as u32;
                }
            }
        }
        for (j, &v) in sum.iter().enumerate() {
            ensure!(self.p[479] == 4 || word(&self.p, 304 + 4 * j) == v, "sums");
        }
        let lock = labels.finalize();
        ensure!(lock[..] == self.p[400..432], "lock");
        for ch in &self.channels {
            for scanline in ch {
                checker.update(scanline);
            }
        }
        Ok((hex(&checker.finalize()), hex(&lock)))
    }
}
pub fn decode(src: &[u8]) -> R<Vec<u8>> {
    let mut job = Job::new(src.to_vec())?;
    job.run()?;
    job.check()?;
    let mut out = Vec::with_capacity(if src[479] == 4 { 7 * N } else { 10 * N });
    for scan in &job.height {
        for v in scan {
            out.extend_from_slice(&v.to_le_bytes());
        }
    }
    for ch in &job.channels[if src[479] == 4 { 3 } else { 0 }..] {
        for line in ch {
            out.extend_from_slice(line);
        }
    }
    Ok(out)
}
