#![forbid(unsafe_code)]
use ai2d::{decode, ha::digest, peek, read, Check, Decoded};
use png::{BitDepth, ColorType, Encoder};
use serde_json::json;
use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
};

fn store(
    root: &Path,
    name: &str,
    w: usize,
    h: usize,
    color: ColorType,
    depth: u8,
    bytes: &[u8],
) -> Check<()> {
    let f = File::create_new(root.join(name)).map_err(|e| e.to_string())?;
    let mut encoder = Encoder::new(std::io::BufWriter::new(f), w as u32, h as u32);
    encoder.set_color(color);
    encoder.set_depth(if depth == 16 {
        BitDepth::Sixteen
    } else {
        BitDepth::Eight
    });
    let mut out = encoder.write_header().map_err(|e| e.to_string())?;
    out.write_image_data(bytes).map_err(|e| e.to_string())?;
    out.finish().map_err(|e| e.to_string())
}
fn unpack(out: &Path, d: &Decoded) -> Check<()> {
    std::fs::create_dir(out).map_err(|e| e.to_string())?;
    let (w, h) = (d.header.w, d.header.h);
    let n = w * h;
    let b = &d.raw;
    let plane = |name: &str, dep: u8, buf: &[u8]| -> Check<()> {
        let mut raw = Vec::with_capacity(n * (dep as usize / 8));
        for q in buf.chunks_exact(2) {
            if dep == 16 {
                raw.push(q[1]);
            }
            raw.push(q[0]);
        }
        store(out, name, w, h, ColorType::Grayscale, dep, &raw)
    };
    let rgb = |name: &str, start: usize| -> Check<()> {
        let mut data = Vec::with_capacity(n * 3);
        for j in start..start + n {
            data.extend_from_slice(&[b[j], b[j + n], b[j + 2 * n]]);
        }
        store(out, name, w, h, ColorType::Rgb, 8, &data)
    };
    match d.header.kind {
        0 | 6 => store(out, "albedo.png", w, h, ColorType::Rgba, 8, b)?,
        1 | 2 => {
            plane("height.png", 16, &b[..2 * n])?;
            if d.header.kind == 1 {
                rgb("albedo.png", 2 * n)?;
            }
            rgb("normal_gl.png", b.len() - 5 * n)?;
            store(
                out,
                "ao.png",
                w,
                h,
                ColorType::Grayscale,
                8,
                &b[b.len() - 2 * n..b.len() - n],
            )?;
            store(
                out,
                "roughness.png",
                w,
                h,
                ColorType::Grayscale,
                8,
                &b[b.len() - n..],
            )?;
        }
        _ => {
            plane("height.png", d.bits[0], &b[..2 * n])?;
            plane("ao.png", d.bits[1], &b[2 * n..])?;
        }
    }
    if let Some(mask) = &d.owner {
        store(out, "ownership.png", w, h, ColorType::Grayscale, 8, mask)?;
    }
    File::create_new(out.join("pixels.bin"))
        .and_then(|mut f| f.write_all(b))
        .map_err(|e| e.to_string())
}
fn edit_cli(args: &[std::ffi::OsString]) -> Check<()> {
    use ai2d::edit::{edit, Action};
    fn small(path: &std::ffi::OsString, limit: u64) -> Check<Vec<u8>> {
        let file = File::open(path).map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        file.take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > limit {
            return Err("oversize edit input".into());
        }
        Ok(bytes)
    }
    let err = "usage: ai2d edit FILE NEW_DIRECTORY [--log JSON] [--patch JSON | --undo]";
    if args.len() < 3 {
        return Err(err.into());
    }
    let mut k = 3;
    let (mut history, mut patch, mut undo) = (None, None, false);
    while k < args.len() {
        match args[k].to_str() {
            Some("--log") if history.is_none() => {
                k += 1;
                history = Some(small(args.get(k).ok_or(err)?, 270000)?);
            }
            Some("--patch") if patch.is_none() && !undo => {
                k += 1;
                patch = Some(small(args.get(k).ok_or(err)?, 16384)?);
            }
            Some("--undo") if !undo && patch.is_none() => undo = true,
            _ => return Err(err.into()),
        }
        k += 1;
    }
    let action = if undo {
        Action::Undo
    } else if let Some(p) = patch.as_deref() {
        Action::Apply(p)
    } else {
        Action::Replay
    };
    let b = read(Path::new(&args[1]))?;
    let d = edit(&b, history.as_deref(), action)?;
    let dest = Path::new(&args[2]);
    unpack(dest, &d.frame)?;
    File::create_new(dest.join("edits.json"))
        .and_then(|mut f| f.write_all(&d.log))
        .map_err(|e| e.to_string())?;
    println!(
        "{}",
        json!({"raw_sha256":digest(&d.frame.raw),"revision":d.revision})
    );
    Ok(())
}
fn main() -> Check<()> {
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    let err = "usage: ai2d peek|verify FILE or ai2d unpack FILE NEW_DIRECTORY";
    let cmd = args.first().and_then(|s| s.to_str()).ok_or(err)?;
    if cmd == "edit" {
        return edit_cli(&args);
    }
    let file = Path::new(args.get(1).ok_or(err)?);
    if cmd == "peek" && args.len() == 2 {
        let h = peek(file)?;
        println!(
            "{}",
            json!({"profile":if h.kind==0{"0.3"}else{ai2d::TYPES[h.kind]},"labels":h.roles,"width":h.w,"height":h.h,"header":h.end,"full_check":false})
        );
        return Ok(());
    }
    let host = matches!(cmd, "verify-host" | "unpack-host");
    let action = cmd.strip_suffix("-host").unwrap_or(cmd);
    if !((action == "verify" && args.len() == 2) || (action == "unpack" && args.len() == 3)) {
        return Err(err.into());
    }
    let bytes = read(file)?;
    // Explicit host mode only. Decoding a document never launches a program.
    let d = if host {
        ai2d::decode_with_raster(&bytes, |src, w, h| {
            let mut stream = std::io::stdin().lock();
            let mut expected = [0u8; 32];
            stream
                .read_exact(&mut expected)
                .map_err(|e| e.to_string())?;
            if hex::encode(expected) != digest(src) {
                return Err("wrong host source".into());
            }
            let mut data = Vec::with_capacity(w * h * 4);
            stream
                .take((w * h * 4 + 1) as u64)
                .read_to_end(&mut data)
                .map_err(|e| e.to_string())?;
            Ok(data)
        })?
    } else {
        decode(&bytes)?
    };
    if action == "unpack" {
        unpack(Path::new(&args[2]), &d)?;
    }
    println!(
        "{}",
        json!({"host_raster":host,"raw_bytes":d.raw.len(),"raw_sha256":digest(&d.raw),"mask_sha256":d.owner.as_ref().map(|v|digest(v)),"width":d.header.w,"height":d.header.h,"labels":d.header.roles})
    );
    Ok(())
}
