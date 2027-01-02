# @refmuse/ai2d (v0.4.0-preview.1)

- **v0.3 (IANA Active Review #1500354)**: `SPEC.md` & `v0.3/SPEC.md` (frozen)
- **v0.4.0-preview**: `v0.4/SPEC.md` (single-file 5-channel PBR & A2Q1)
- **Zero-Dependency CLI**: `npx @refmuse/ai2d inspect|verify|edit|undo|export-maps examples/tile.ai2d`

## Cold-Start 2K 5-Channel PBR Reader, WebGPU Upload & CAS Edit Quickstart

```sh
# 1. Inspect 2048x2048 5-channel (Albedo, OpenGL +Y Normal, Roughness, AO, Height) .ai2d container
npx @refmuse/ai2d inspect ./Basalt.ai2d --json

# 2. Optimistic 180-byte ED21 regional edit (immediate deterministic rejection on stale base_digest)
npx @refmuse/ai2d edit ./Basalt.ai2d --out ./Basalt.edited.ai2d --target 1 --op tint --rgb 160,152,144 --pct 50 --roughness-delta -8 --expect-digest db7a796b5574e43f6326cc900316ef868f3248ba0221d2a6588a392744ae8d90

# 3. Undo bit-exactly or export standard 2048x2048 5-channel PNG maps
npx @refmuse/ai2d undo ./Basalt.edited.ai2d --out ./Basalt.restored.ai2d
npx @refmuse/ai2d export-maps ./Basalt.edited.ai2d --out-dir ./basalt_2k_maps --format png
```

Browse all 138 crawlable 2K PBR surfaces at `https://refmuse.com/materials` (`Accept: text/markdown` supported) or connect zero-key MCP at `https://refmuse.com/mcp`.
