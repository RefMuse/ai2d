//! Bounded A2Q1 arithmetic decoder. No caller-provided pointer arithmetic.
use crate::Check;
const Q: u32 = 1 << 28;
const H: u32 = 2 * Q;
const T: u32 = 3 * Q;
struct Bits<'a> {
    bytes: &'a [u8],
    index: usize,
    lo: u32,
    hi: u32,
    code: u32,
    counts: Vec<[u16; 2]>,
}
impl Bits<'_> {
    fn read(&mut self) -> Check<u32> {
        let a = *self
            .bytes
            .get(self.index >> 3)
            .ok_or("truncated arithmetic code")?;
        let q = (a >> (7 - (self.index & 7))) & 1;
        self.index += 1;
        Ok(u32::from(q))
    }
    fn bit(&mut self, ctx: usize) -> Check<u32> {
        let [mut n, mut s] = self.counts[ctx];
        let cut = self.lo
            + ((u64::from(self.hi - self.lo + 1) * u64::from(2 * (n - s) + 1))
                / u64::from(2 * n + 2)) as u32;
        let v = u32::from(self.code >= cut);
        if v == 1 {
            self.lo = cut;
        } else {
            self.hi = cut - 1;
        }
        if n >= 16382 {
            n >>= 1;
            s >>= 1;
        }
        self.counts[ctx] = [n + 1, s + v as u16];
        loop {
            let off = if self.hi < H {
                0
            } else if self.lo >= H {
                H
            } else if self.lo >= Q && self.hi < T {
                Q
            } else {
                break;
            };
            self.lo = (self.lo - off) * 2;
            self.hi = (self.hi - off) * 2 + 1;
            self.code = (self.code - off) * 2 + self.read()?;
        }
        Ok(v)
    }
}
pub fn decode(src: &[u8], w: usize, h: usize, k: usize) -> Check<Vec<u8>> {
    check!(
        src.len() >= 11
            && src.len() <= 2 * w * h + 65536
            && &src[..4] == b"A2Q1"
            && crate::u16le(src, 4) == w
            && crate::u16le(src, 6) == h
            && src[8] as usize == k,
        "mask header"
    );
    let mode = src[9];
    if mode == 3 {
        check!(src.len() == 11 && src[10] as usize <= k, "constant mask");
        return Ok(vec![src[10]; w * h]);
    }
    check!(
        mode < 3 && src.len() >= 15 && src[src.len() - 4..] == [0; 4],
        "mask terminator"
    );
    let mut r = Bits {
        bytes: src,
        index: 80,
        lo: 0,
        hi: 4 * Q - 1,
        code: 0,
        counts: vec![[0; 2]; 16384],
    };
    for _ in 0..30 {
        r.code = (r.code << 1) | r.read()?;
    }
    let nb = if k > 2 {
        usize::BITS - (k - 2).leading_zeros()
    } else {
        0
    };
    let mut last = 1usize;
    let mut dst = vec![0u8; w * h];
    let at = |b: &[u8], x: isize, y: isize| -> usize {
        if x < 0 || y < 0 || x >= w as isize {
            0
        } else {
            b[y as usize * w + x as usize] as usize
        }
    };
    for y in 0..h as isize {
        let (mut a, mut b, mut c) = (0usize, 0usize, 0usize);
        for i in -3..3 {
            b = (b << 1) | usize::from(at(&dst, i, y - 1) != 0);
            c = (c << 1) | usize::from(at(&dst, i, y - 2) != 0);
        }
        for x in 0..w as isize {
            b = ((b << 1) | usize::from(at(&dst, x + 3, y - 1) != 0)) & 127;
            c = ((c << 1) | usize::from(at(&dst, x + 3, y - 2) != 0)) & 127;
            let ctx = match mode {
                0 => (a & 3) | ((b & 62) << 1) | ((c & 28) << 5),
                1 => (a & 7) | (b << 3) | ((c & 28) << 8),
                _ => {
                    (a & 3)
                        | ((b & 62) << 1)
                        | ((c & 62) << 6)
                        | (usize::from(at(&dst, x, y - 3) != 0) << 12)
                }
            };
            let hit = r.bit(ctx)? as usize;
            a = (a << 1) | hit;
            if hit == 0 {
                continue;
            }
            let mut id = 1usize;
            if k > 1 {
                let (l, u, ul, ur) = (
                    at(&dst, x - 1, y),
                    at(&dst, x, y - 1),
                    at(&dst, x - 1, y - 1),
                    at(&dst, x + 1, y - 1),
                );
                let g = if l == ul && u > 0 {
                    u
                } else {
                    [l, u, ur, ul, last]
                        .into_iter()
                        .find(|v| *v > 0)
                        .ok_or("mask context")?
                };
                let ctx = 8192
                    + [
                        l > 0,
                        u > 0,
                        ul > 0,
                        ur > 0,
                        l == u,
                        l == ul,
                        u == ur,
                        last == g,
                    ]
                    .iter()
                    .enumerate()
                    .map(|(j, v)| usize::from(*v) << j)
                    .sum::<usize>();
                if r.bit(ctx)? == 0 {
                    id = g;
                } else {
                    let mut node = 1;
                    for _ in 0..nb {
                        node = node * 2 + r.bit(8704 + 64 * g + node)? as usize;
                    }
                    let q = node - (1 << nb) + 1;
                    id = q + usize::from(q >= g);
                }
            }
            check!(id <= k, "owner range");
            dst[y as usize * w + x as usize] = id as u8;
            last = id;
        }
    }
    check!(
        src.len() == r.index.div_ceil(8) + usize::from((8 - r.index % 8) % 8 < 4),
        "arithmetic tail"
    );
    Ok(dst)
}
