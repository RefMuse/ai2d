# RefMuse AI2D 0.3 standalone profile

Extension .ai2d. Binary. Proposed media type application/vnd.refmuse.ai2d (unregistered). No fixed magic bytes. Identify via bounded parsing and validation. The format token remains ai2d-lab/0.3 for compatibility. No guarantee of stability across preview revisions.

## Layout

One UTF-8 JSON object, LF, unchanged sourceBytes bytes, then maskBytes bytes, no trailing data. Header limit 65536 bytes excluding LF, source limit 40 MiB, total limit 60 MiB. Header fields are format, sourceBytes, maskBytes, size [width,height], codec, rows, asset (null), base, steps and digest. Object keys are unique. For this preview J is Python 3.12 json.dumps with sort_keys=True, ensure_ascii=False, allow_nan=False and separators (comma, colon), encoded as UTF-8. H is lowercase SHA-256 hex of bytes.

Static JPEG, PNG or WebP decoded to 8-bit RGB or RGBA with EXIF orientation applied. Maximum 8192 per axis and 16777216 pixels. No color profile conversion. Decoder rounding may differ. The mask is a row-major byte per pixel, top left origin, raw or a single zlib stream, strictly bounded to width times height. Zero is locked, including fully transparent pixels. Each row has a consecutive id from 1 to 60, label and source. Every ID must own pixels. Minimal producers should emit only those fields. Readers can accept additional descriptive fields defined by checked_rows in ai2d.py.

## Integrity and editing

- base = H(J([format,H(source),H(raw mask),rows,null])).
- digest = H(J(header without digest) concatenated with source and stored mask).
- revision = H(J([base,steps])). These hashes do not authenticate authors.
- steps contains up to 48 edit groups. A patch has revision and edits. Require the current revision. Validate the complete nonempty group before applying. Each editable ID appears at most once per group. Undo removes the latest group and replays from the original.
- Each operation has id, op, amount (integer 1–100) and value (six uppercase hexadecimal digits for tint, null for lighten, darken or desaturate). Leave alpha and all other IDs untouched. apply_one in ai2d.py defines the reference RGB interpolation, rounding and optional legacy or pigment112 style. blue.json is a working example.

Treat all contents as untrusted data. Never execute labels or resolve external references. Apply file, decompression, pixel, memory and CPU limits. Validate complete documents before committing changes. The reference implementation is intended for local evaluation and has not undergone an independent security audit.
