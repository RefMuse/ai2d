# Credits and sample provenance

Copyright 2026 RefMuse. The implementation, documentation and example rights held by RefMuse are offered under the accompanying [MIT license](LICENSE). Keep the copyright and permission notice when redistributing substantial portions.

| Files | Source |
| --- | --- |
| `legacy/shapes.ai2d` and `legacy/blue.json` | Original RefMuse v0.3 geometric test image, authored region map and example patch. |
| `examples/tokens.ai2d` and `examples/cobalt.json` | Original RefMuse geometric RGBA test pattern and authored edit. |
| `examples/ha16.ai2d`, `examples/hra6.ai2d` and `examples/apx.ai2d` | Original mathematical gradients and ramps with authored geometric regions. These are precision fixtures. |
| `examples/bamboo.ai2d` and `examples/bamboo-physical.ai2d` | Two variants of the same RefMuse Evergreen batch 04 generated study, *Rain-slicked bamboo woven mat*. The source record identifies Google Flow, Nano Banana 3. RefMuse prepared the seamless surface, derived its material channels and authored one whole-surface edit region. The public examples contain derived surface data. |

The bamboo study is identified as generated content. No third-party scan collection or CC0 provenance is claimed for that example. The companion contains no albedo. Neither package asserts a physical scale for the weave.

The Python components use NumPy and Pillow. The Rust dependency list and exact versions are in `rust/Cargo.toml` and `rust/Cargo.lock`. These dependencies are installed separately under their own terms. No third-party libraries, font files, model weights or native binaries are bundled. The web modules and the self-contained viewer use browser primitives. The viewer embeds only the v0.3 geometric document for its startup example.

