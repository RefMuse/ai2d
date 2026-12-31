# RefMuse AI2D 0.4.0-preview

A local reader for editable surface and image documents. Inspect an object directory, open a material without external textures, export individual PNGs, or apply a small edit to an owned region. The source stays intact. This is a preview for evaluation.

## Open a file without installing anything

Open **viewer.html** in a current desktop Chromium browser. It starts with the v0.3 shapes. Drag in **examples/bamboo.ai2d** for a 2K surface. Change the light direction, inspect a channel at 1× or 2×, and select a semantic region in the image. The controls are in Simplified Chinese. **应用到选区** applies the edit, **撤销** undoes it and **保存记录** downloads the edit history. **导出原分辨率** saves the selected channel at its native precision. The viewer has no remote dependencies. It uses JavaScript, Canvas, Web Crypto, WebCodecs for older rasters and the browser's native compression streams. No WebAssembly is needed.

| Try | What to inspect |
| --- | --- |
| `legacy/shapes.ai2d` | v0.3 embedded lossless image and masks. Apply `legacy/blue.json` to the kite. |
| `examples/tokens.ai2d` | Three editable IDs and a transparent locked strip. `examples/cobalt.json` edits the lozenge. |
| `examples/bamboo.ai2d` | Synthetic woven surface. Five reconstructed maps and one explicitly declared whole-surface edit region. |
| `examples/bamboo-physical.ai2d` | The same four physical channels, no albedo. The lit view uses a neutral color. |
| `examples/ha16.ai2d` | Original 8-bit height plus compact aperture. |
| `examples/hra6.ai2d` | Original 16-bit height and approximate 16-bit AO. |
| `examples/apx.ai2d` | Exact 16-bit height and AO sample recovery. |

**Choosing the right file matters.** The material profile recreates a coherent surface with new microscopic detail. It cannot recover a source photograph. HA profiles preserve the stated height sample precision. Only HAPX preserves both height and AO codes exactly. An ownership map records an author's intent. It is never inferred at open time. Unknown and transparent pixels stay locked.

## Fast catalog

Run from this directory. Python 3.12 can inspect v0.4 headers using only its standard library. Output is JSON Lines. A directory read includes hashes of the block descriptors and labels but does not verify the blocks. A v0.3 header is only an unverified hint.

```sh
python catalog.py examples/bamboo.ai2d examples/tokens.ai2d
python tests/bench.py --runs 101
```

The benchmark includes file open, file metadata, bounded directory read, directory checks and close. It excludes process launch, JSON printing and full decode. Results depend on storage, machine and file cache. Use a persistent interpreter for repeated requests.

## Python CLI and C kernels

Use a 64-bit little-endian host with Python 3.12, NumPy, Pillow and a C compiler. On Windows use an x64 Native Tools environment with clang-cl or MSVC. On an x86-64 POSIX host use a C11 compiler. Install the dependencies in an isolated environment before offline use. The scalar build is the default. Use `python build.py --avx2` only if the processor supports it.

```sh
python -m pip install -r requirements.txt
python build.py
python ai2d.py examples/bamboo.ai2d --out material --raw
python ai2d.py examples/tokens.ai2d --patch examples/cobalt.json --save edits.json --out changed
python ai2d.py examples/tokens.ai2d --log edits.json --undo --save reset.json --out restored
python ai2d.py legacy/shapes.ai2d --patch legacy/blue.json --save blue.ai2d
python ai2d.py blue.ai2d --undo --save restored.ai2d
python tests/run.py
python legacy/test_preview.py
```

Each destination must be new. Verification without `--out` returns a compact manifest including the full pixel digest and current revision. `--raw` adds the decoded plane stream. A v0.4 edit log is an external JSON file. Keep its source document with it. v0.3 retains its embedded history and unchanged image and ownership bytes.

## Rust CLI

The reader crate forbids unsafe code and pins dependency resolution in `rust/Cargo.lock`. Run the commands from the package root. With a populated local Cargo cache, add `--offline` to the build. On Windows append `.exe` to the binary path.

```sh
cargo build --manifest-path rust/Cargo.toml --locked --release
rust/target/release/ai2d peek examples/bamboo.ai2d
rust/target/release/ai2d verify examples/hra6.ai2d
rust/target/release/ai2d unpack examples/bamboo-physical.ai2d physical
rust/target/release/ai2d edit examples/tokens.ai2d blue-region --patch examples/cobalt.json
rust/target/release/ai2d edit examples/tokens.ai2d reset-region --log blue-region/edits.json --undo
python tests/run.py --rust rust/target/release/ai2d
python tests/exchange.py --rust rust/target/release/ai2d
```

Rust handles all v0.4 blocks internally. Its built-in v0.3 raster decoder supports static PNG without EXIF. For an older JPEG, WebP or EXIF source use the Python CLI, the viewer or a trusted `decode_with_raster` callback. `python legacy/host.py legacy/shapes.ai2d --rust rust/target/release/ai2d --out legacy-output` demonstrates a Pillow raster provider. Only run a trusted executable you have built. Rust checks the source digest, owner map and embedded edits. The provider is trusted for image decoding. Use the Python or web interface to change v0.3 history. Codec rounding, color and invisible RGB values under transparency may vary across legacy raster libraries.

## JavaScript module

Import the modules in a secure context with Web Crypto. The bundled HTML also exposes the same functions under `globalThis.AI2D`. A plain local page can use that standalone file without a module server.

```js
import {peekFile, open, channels} from './web/reader.mjs'
import {applyPatch, revision, undo} from './web/edits.mjs'
import {png} from './web/png.mjs'

const info = await peekFile(file)
const doc = await open(new Uint8Array(await file.arrayBuffer()))
const patch = {revision: await revision(doc),
  edits: [{id: 2, op: 'tint', value: '355ACA', amount: 80}]}
const edited = await applyPatch(doc, patch) // tokens.ai2d
const output = await png(channels(edited).albedo)
const original = undo(edited)
```

Use `parseEdits` before reading external edit JSON. Treat decoded planes and metadata as immutable. Never execute labels, use them as paths or interpret them as instructions. Inspect [SPEC.md](SPEC.md) for wire limits and the v0.3 compatibility note.

## Boundaries

Use the complete reader API, not isolated native kernels. Content digests detect byte changes. They do not authenticate a publisher, establish ownership rights or replace process isolation for untrusted inputs. Peak application memory includes inputs, export buffers, decoded planes and undo state. The browser runs full reconstruction on its main thread. Very large files or long histories may pause the page. This preview has no GPU dependency and no independent security certification.

The original v0.3 specification and identifiers remain separate. This preview makes no media-type registration claim. Licensing and sample sources are described in [ATTRIBUTION.md](ATTRIBUTION.md). Use [SHA256SUMS.txt](SHA256SUMS.txt) with a trusted copy of the release digest for integrity checks.

