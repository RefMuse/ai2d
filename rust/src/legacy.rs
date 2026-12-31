//! v0.3 standalone document compatibility. The raster adapter receives bytes, never a URI.
use crate::{hash, Check, Decoded, Header};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
const V: &str = "ai2d-lab/0.3";
fn canonical(x: &Value) -> Check<Vec<u8>> {
    // v0.3 J uses Python-style decimal exponents and sorted member names.
    fn write(v: &Value, out: &mut Vec<u8>) -> Check<()> {
        match v {
            Value::Object(fields) => {
                out.push(b'{');
                let mut keys = fields.keys().collect::<Vec<_>>();
                keys.sort_unstable();
                for (i, key) in keys.into_iter().enumerate() {
                    if i != 0 {
                        out.push(b',');
                    }
                    serde_json::to_writer(&mut *out, key).map_err(|e| e.to_string())?;
                    out.push(b':');
                    write(&fields[key], out)?;
                }
                out.push(b'}');
            }
            Value::Array(values) => {
                out.push(b'[');
                for (i, a) in values.iter().enumerate() {
                    if i != 0 {
                        out.push(b',');
                    }
                    write(a, out)?;
                }
                out.push(b']');
            }
            Value::Number(n) if n.is_f64() => {
                let f = n.as_f64().ok_or("legacy decimal")?;
                let s = format!("{f:?}");
                if let Some((m, e)) = s.split_once('e') {
                    let exponent = e.parse::<i32>().map_err(|e| e.to_string())?;
                    out.extend_from_slice(format!("{m}e{exponent:+03}").as_bytes());
                } else {
                    out.extend_from_slice(s.as_bytes());
                }
            }
            _ => serde_json::to_writer(out, v).map_err(|e| e.to_string())?,
        }
        Ok(())
    }
    let mut bytes = Vec::new();
    write(x, &mut bytes)?;
    Ok(bytes)
}
// Only after the JSON parser accepts the syntax. Duplicate keys lose at least one member.
fn unique_members(buf: &[u8], doc: &Value) -> bool {
    fn count(v: &Value) -> usize {
        match v {
            Value::Object(m) => m.len() + m.values().map(count).sum::<usize>(),
            Value::Array(a) => a.iter().map(count).sum(),
            _ => 0,
        }
    }
    let (mut quote, mut escape, mut members) = (false, false, 0);
    for &c in buf {
        if escape {
            escape = false;
        } else if quote && c == b'\\' {
            escape = true;
        } else if c == b'"' {
            quote = !quote;
        } else if !quote && c == b':' {
            members += 1;
        }
    }
    members == count(doc)
}
fn parse(b: &[u8], size: usize) -> Check<(Header, Value, usize)> {
    check!(size <= 60 * 1024 * 1024, "legacy limit");
    let n = b
        .iter()
        .take(65537)
        .position(|x| *x == 10)
        .ok_or("legacy header")?;
    let doc: Value = serde_json::from_slice(&b[..n]).map_err(|e| e.to_string())?;
    check!(unique_members(&b[..n], &doc), "duplicate legacy key");
    check!(
        doc["format"] == V
            && doc["asset"].is_null()
            && doc.get("asset").is_some()
            && doc.as_object().is_some_and(|m| m.len() == 10),
        "legacy profile"
    );
    let s = doc["sourceBytes"].as_u64().ok_or("source")?;
    let m = doc["maskBytes"].as_u64().ok_or("mask")?;
    check!(
        (1..=40 * 1024 * 1024).contains(&s)
            && (1..=16777216 + 65536).contains(&m)
            && n as u64 + 1 + s + m == size as u64,
        "length"
    );
    let dim = doc["size"].as_array().ok_or("size")?;
    check!(dim.len() == 2, "shape");
    let w = dim[0].as_u64().ok_or("width")?;
    let h = dim[1].as_u64().ok_or("height")?;
    check!(
        (1..=8192).contains(&w) && (1..=8192).contains(&h) && w * h <= 16777216,
        "dimensions"
    );
    let rows = doc["rows"].as_array().ok_or("rows")?;
    check!(rows.len() <= 60, "row count");
    let mut roles = Vec::new();
    for (j, row) in rows.iter().enumerate() {
        let keys = row.as_object().ok_or("row")?;
        check!(
            keys.keys().all(|k| matches!(
                k.as_str(),
                "id" | "label"
                    | "source"
                    | "part"
                    | "en"
                    | "disputed"
                    | "review"
                    | "score"
                    | "thing"
            )),
            "row key"
        );
        check!(row["id"].as_u64() == Some(j as u64 + 1), "row ID");
        for tag in ["label", "source", "part", "en"] {
            if (tag == "part" || tag == "en") && row.get(tag).is_none() {
                continue;
            }
            let s = row[tag].as_str().ok_or("row text")?;
            check!(
                (1..=64).contains(&s.chars().count())
                    && s.chars()
                        .all(|c| c.is_alphanumeric() || "_ /.-".contains(c)),
                "row syntax"
            )
        }
        if let Some(score) = row.get("score") {
            check!(
                score.as_f64().is_some_and(|a| (0.0..=1.0).contains(&a)),
                "score"
            );
        }
        if let Some(d) = row.get("disputed") {
            check!(d.is_boolean(), "disputed");
        }
        if let Some(review) = row.get("review") {
            let a = review["top"].as_array().ok_or("review")?;
            check!(
                a.len() == 3
                    && a.iter().all(|v| v
                        .as_str()
                        .is_some_and(|t| (1..=48).contains(&t.chars().count())
                            && t.chars().all(|c| c.is_alphanumeric() || "_ -".contains(c))))
                    && row["disputed"] == (a[0] != row["label"]),
                "review syntax"
            );
        }
        roles.push(row["label"].as_str().ok_or("row")?.to_owned());
    }
    Ok((
        Header {
            w: w as usize,
            h: h as usize,
            kind: 0,
            roles,
            parts: vec![],
            mask: [0; 32],
            end: n + 1,
        },
        doc,
        s as usize,
    ))
}
pub(super) fn peek(b: &[u8], size: usize) -> Check<Header> {
    Ok(parse(b, size)?.0)
}
pub(super) fn png_raster(src: &[u8], w: usize, h: usize) -> Check<Vec<u8>> {
    use png::{ColorType, Decoder, Transformations};
    check!(
        src.len() > 24 && src.starts_with(b"\x89PNG\r\n\x1a\n") && src[24] <= 8,
        "use decode_with_raster or the Python CLI for legacy JPEG/WebP"
    );
    let mut decoder = Decoder::new(std::io::Cursor::new(src));
    decoder.set_transformations(Transformations::EXPAND);
    decoder.set_limits(png::Limits {
        bytes: 96 * 1024 * 1024,
    });
    let mut rd = decoder.read_info().map_err(|e| e.to_string())?;
    let i = rd.info();
    check!(
        i.width as usize == w
            && i.height as usize == h
            && i.animation_control.is_none()
            && i.exif_metadata.is_none(),
        "PNG dimensions, animation or EXIF"
    );
    let mut dst = vec![0u8; rd.output_buffer_size().ok_or("raster size")?];
    let info = rd.next_frame(&mut dst).map_err(|e| e.to_string())?;
    let mut rgba = Vec::with_capacity(w * h * 4);
    for p in dst[..info.buffer_size()].chunks_exact(info.color_type.samples()) {
        rgba.extend_from_slice(&match info.color_type {
            ColorType::Grayscale => [p[0], p[0], p[0], 255],
            ColorType::Rgb => [p[0], p[1], p[2], 255],
            ColorType::GrayscaleAlpha => [p[0], p[0], p[0], p[1]],
            ColorType::Rgba => [p[0], p[1], p[2], p[3]],
            _ => return Err("unexpanded PNG".into()),
        });
    }
    Ok(rgba)
}
fn replay(raw: &mut [u8], owner: &[u8], steps: &Value, k: usize) -> Check<()> {
    let groups = steps.as_array().ok_or("steps")?;
    check!(groups.len() <= 48, "history");
    for group in groups {
        let g = group.as_array().ok_or("edit group")?;
        check!(!g.is_empty() && g.len() <= k, "group length");
        let mut changes = [None; 61];
        for p in g {
            let keys = p.as_object().ok_or("operation")?;
            check!(
                keys.keys()
                    .all(|k| matches!(k.as_str(), "id" | "op" | "amount" | "value" | "style"))
                    && p.get("value").is_some(),
                "fields"
            );
            let id = p["id"].as_u64().ok_or("id")?;
            let amt = p["amount"].as_u64().ok_or("amount")?;
            check!(
                id > 0
                    && id <= k as u64
                    && changes[id as usize].is_none()
                    && (1..=100).contains(&amt),
                "edit bounds"
            );
            let op = p["op"].as_str().ok_or("operation")?;
            let style = match p.get("style") {
                None => "",
                Some(v) => v.as_str().ok_or("style")?,
            };
            check!(
                p.get("style").is_none()
                    || style == "legacy"
                    || (style == "pigment112" && op == "tint"),
                "style"
            );
            let mut v = [0u8; 3];
            if op == "tint" {
                let text = p["value"].as_str().ok_or("color")?;
                check!(
                    text.len() == 6
                        && text
                            .bytes()
                            .all(|v| v.is_ascii_digit() || (b'A'..=b'F').contains(&v)),
                    "color syntax"
                );
                hex::decode_to_slice(text, &mut v).map_err(|e| e.to_string())?;
            } else {
                check!(
                    matches!(op, "lighten" | "darken" | "desaturate") && p["value"].is_null(),
                    "edit type"
                );
            }
            changes[id as usize] = Some((op, style, amt as f64 / 100., v.map(f64::from)));
        }
        for (px, &id) in raw.chunks_exact_mut(4).zip(owner) {
            if let Some((op, style, m, v)) = changes[id as usize] {
                let l = px[0] as f64 * 0.2126 + px[1] as f64 * 0.7152 + px[2] as f64 * 0.0722;
                let t = v[0] * 0.2126 + v[1] * 0.7152 + v[2] * 0.0722;
                for j in 0..3 {
                    let y = match op {
                        "lighten" => 255.,
                        "darken" => 0.,
                        "desaturate" => l,
                        _ if style == "pigment112" => {
                            if l <= 112. {
                                l / 112. * v[j]
                            } else {
                                v[j] + (l - 112.) / 143. * (255. - v[j])
                            }
                        }
                        _ if style != "legacy" && v[0] == v[1] && v[1] == v[2] => {
                            if l < 128. {
                                l / 128. * t
                            } else {
                                t + (l - 128.) / 127. * (255. - t)
                            }
                        }
                        _ => {
                            let a = (l / t.max(0.00001)).min(1.);
                            let b = ((l - t) / (255. - t).max(0.00001)).max(0.);
                            a * (1. - b) * v[j] + 255. * b
                        }
                    };
                    let z = px[j] as f64;
                    px[j] = (z + m * (y - z)).round_ties_even().clamp(0., 255.) as u8;
                }
            }
        }
    }
    Ok(())
}
/// Supply a trusted, size-bounded static RGB(A) decoder. The result must be oriented RGBA8.
pub fn decode_with_raster<F>(b: &[u8], raster: F) -> Check<Decoded>
where
    F: FnOnce(&[u8], usize, usize) -> Check<Vec<u8>>,
{
    use flate2::{Decompress, FlushDecompress, Status};
    let (mut header, mut doc, s) = parse(b, b.len())?;
    let (w, h) = (header.w, header.h);
    let body = &b[header.end..];
    let src = &body[..s];
    let digest = doc
        .as_object_mut()
        .ok_or("legacy object")?
        .remove("digest")
        .ok_or("digest")?;
    let mut d = Sha256::new();
    d.update(canonical(&doc)?);
    d.update(body);
    check!(digest == hex::encode(d.finalize()), "document digest");
    let data = &body[s..];
    let n = w * h;
    let owner = match doc["codec"].as_str() {
        Some("raw") => {
            check!(data.len() == n, "raw mask length");
            data.to_vec()
        }
        Some("zlib") => {
            let mut raw = vec![0u8; n + 1];
            let mut z = Decompress::new(true);
            let status = z
                .decompress(data, &mut raw, FlushDecompress::Finish)
                .map_err(|e| e.to_string())?;
            check!(
                status == Status::StreamEnd
                    && z.total_in() == data.len() as u64
                    && z.total_out() == n as u64,
                "zlib extent"
            );
            raw.pop();
            raw
        }
        _ => return Err("codec".into()),
    };
    header.mask = hash(&owner);
    let base = canonical(&json!([
        V,
        hex::encode(hash(src)),
        hex::encode(header.mask),
        doc["rows"],
        null
    ]))?;
    check!(hex::encode(hash(&base)) == doc["base"], "base");
    let k = header.roles.len();
    let mut seen = [false; 61];
    for &v in &owner {
        check!(v as usize <= k, "mask ID");
        seen[v as usize] = true;
    }
    check!(seen[1..k + 1].iter().all(|v| *v), "empty role");
    let mut raw = raster(src, w, h)?;
    check!(
        raw.len() == 4 * n
            && !raw
                .chunks_exact(4)
                .zip(&owner)
                .any(|(p, id)| p[3] == 0 && *id != 0),
        "raster mismatch"
    );
    replay(&mut raw, &owner, &doc["steps"], k)?;
    Ok(Decoded {
        raw,
        header,
        owner: Some(owner),
        bits: [8, 8],
        calibration: None,
    })
}
