//! Replay-only semantic edits over an immutable 0.4 source.
//! The typed field order below is also the ascending wire key order.
use crate::{decode, ha::digest, Check, Decoded, MAGIC};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Op {
    Tint,
    Roughness,
    Ao,
}
#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum Target {
    Color(String),
    Sample(u16),
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Change {
    amount: u8,
    id: u8,
    op: Op,
    value: Target,
}
type Group = Vec<Change>;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Patch {
    edits: Group,
    revision: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Log {
    base: String,
    format: String,
    groups: Vec<Group>,
    revision: String,
}

#[derive(Clone, Copy)]
enum Paint {
    Color([u8; 3]),
    Scalar(usize, u16),
    Aperture(u16),
}
fn validate(doc: &Decoded, g: &Group) -> Check<[Option<(Paint, u32)>; 61]> {
    let k = doc.header.roles.len();
    check!(!g.is_empty() && g.len() <= k, "group length");
    let mut map = [None; 61];
    for c in g {
        let id = c.id as usize;
        check!(
            id > 0 && id <= k && map[id].is_none() && (1..=100).contains(&c.amount),
            "owner or strength"
        );
        let cmd = match (&c.op, &c.value, doc.header.kind) {
            (Op::Tint, Target::Color(s), 1 | 6) => {
                check!(
                    s.len() == 6
                        && s.bytes()
                            .all(|b| b.is_ascii_digit() || (b'A'..=b'F').contains(&b)),
                    "RGB"
                );
                let mut v = [0; 3];
                hex::decode_to_slice(s, &mut v).map_err(|e| e.to_string())?;
                Paint::Color(v)
            }
            (Op::Ao, Target::Sample(v), 1 | 2) if *v < 256 => Paint::Scalar(2, *v),
            (Op::Roughness, Target::Sample(v), 1 | 2) if *v < 256 => Paint::Scalar(1, *v),
            (Op::Ao, Target::Sample(v), 3..=5) if u32::from(*v) < 1u32 << doc.bits[1] => {
                Paint::Aperture(*v)
            }
            _ => return Err("operation or precision".into()),
        };
        map[id] = Some((cmd, u32::from(c.amount)));
    }
    Ok(map)
}
fn apply(doc: &mut Decoded, g: &Group) -> Check<()> {
    let map = validate(doc, g)?;
    let owner = doc.owner.as_ref().ok_or("locked")?;
    let n = owner.len();
    let b = &mut doc.raw;
    let mut changes = 0;
    for (i, id) in owner.iter().enumerate() {
        let Some((cmd, a)) = map[*id as usize] else {
            continue;
        };
        let mut blend = |v: u16, t: u16| {
            let next = ((u32::from(v) * (100 - a) + u32::from(t) * a + 50) / 100) as u16;
            if next != v {
                changes += 1;
            }
            next
        };
        match cmd {
            Paint::Color(rgb) => {
                for (c, t) in rgb.iter().enumerate() {
                    let j = if doc.header.kind == 6 {
                        4 * i + c
                    } else {
                        (2 + c) * n + i
                    };
                    b[j] = blend(b[j] as u16, *t as u16) as u8;
                }
            }
            Paint::Scalar(from_end, t) => {
                let j = b.len() - from_end * n + i;
                b[j] = blend(b[j] as u16, t) as u8;
            }
            Paint::Aperture(t) => {
                let j = 2 * (n + i);
                let old = u16::from_le_bytes([b[j], b[j + 1]]);
                b[j..j + 2].copy_from_slice(&blend(old, t).to_le_bytes());
            }
        }
    }
    check!(changes != 0, "no change");
    Ok(())
}
fn json<T: Serialize>(o: &T) -> Check<Vec<u8>> {
    serde_json::to_vec(o).map_err(|e| e.to_string())
}
fn revision(base: &str, groups: &[Group]) -> Check<String> {
    check!(
        groups.len() <= 48 && json(&groups)?.len() <= 262144,
        "history limit"
    );
    Ok(digest(&json(&(base, groups))?))
}
pub enum Action<'a> {
    Replay,
    Apply(&'a [u8]),
    Undo,
}
pub struct ResultFrame {
    pub frame: Decoded,
    pub log: Vec<u8>,
    pub revision: String,
}
/// For undo, even the discarded group is verified before returning any scratch state.
pub fn edit(document: &[u8], history: Option<&[u8]>, action: Action<'_>) -> Check<ResultFrame> {
    check!(
        document.starts_with(MAGIC),
        "use embedded v0.3 patch semantics for legacy documents"
    );
    let mut doc = decode(document)?;
    let base = digest(document);
    let mut groups = if let Some(bytes) = history {
        check!(
            bytes.len() <= 270000 && !bytes.contains(&b'\\'),
            "log syntax"
        );
        let log: Log = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        check!(
            log.format == "ai2d-edits/0.4"
                && log.base == base
                && log.revision == revision(&base, &log.groups)?,
            "log binding"
        );
        log.groups
    } else {
        Vec::new()
    };
    let mut before_last = None;
    for (i, g) in groups.iter().enumerate() {
        if matches!(action, Action::Undo) && i + 1 == groups.len() {
            before_last = Some(doc.raw.clone());
        }
        apply(&mut doc, g)?;
    }
    match action {
        Action::Replay => {}
        Action::Apply(bytes) => {
            check!(
                bytes.len() <= 16384 && !bytes.contains(&b'\\'),
                "patch syntax"
            );
            let p: Patch = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
            check!(
                groups.len() < 48 && p.revision == revision(&base, &groups)?,
                "patch revision or history limit"
            );
            apply(&mut doc, &p.edits)?;
            groups.push(p.edits);
        }
        Action::Undo => {
            doc.raw = before_last.ok_or("no edits")?;
            groups.pop();
        }
    }
    let rev = revision(&base, &groups)?;
    let mut log = json(&Log {
        base,
        format: "ai2d-edits/0.4".into(),
        groups,
        revision: rev.clone(),
    })?;
    log.push(b'\n');
    Ok(ResultFrame {
        frame: doc,
        log,
        revision: rev,
    })
}
