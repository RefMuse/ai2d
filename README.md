# AI-Native 5-Channel Seamless PBR Material Format (`.ai2d`) — Open-Source Multi-Channel PNG Direct Writer (`pack`), 180-Byte Regional CAS Lock & Ed25519 Copyright Guard

**`@refmuse/ai2d` (`v0.4.0-preview.2`)** is the MIT open-source reader, **zero-dependency multi-channel PNG direct writer (`pack`)**, **180-byte `ED21` optimistic Compare-And-Swap (CAS) regional material editor**, and **Ed25519 `ai_copyright_guard` verifier** for the RefMuse `.ai2d` AI-native PBR material & semantic surface format.

- **Browse 138 Exclusive 2K / 1K 5-Channel Seamless PBR Materials (`.ai2d` + 5-Channel PNG)**: [https://refmuse.com/materials](https://refmuse.com/materials)
- **Zero-Key Streamable HTTP MCP Server for AI Game-Dev Agents**: `https://refmuse.com/mcp`
- **6 Matched Game-Dev Genre Kits (PBR Materials + CC0 3D Props + Kelvin/EV100 Lighting)**: [https://refmuse.com/kits](https://refmuse.com/kits)
- **Format Benchmarks (`<30 ms` WebGPU BC7/BC5/BC4 Upload, `-78.1%` VRAM, `180 B` CAS Edit)**: [https://refmuse.com/benchmarks/ai-native-formats-v202701](https://refmuse.com/benchmarks/ai-native-formats-v202701)
- **Format Specifications**: [IANA v0.3 (`#1500354`)](SPEC.md) · [`v0.3/SPEC.md`](v0.3/SPEC.md) · [Single-File 5-Channel PBR v0.4 (`v0.4/SPEC.md`)](v0.4/SPEC.md)
- **Companion Open Formats & MCP Kit**: [`RefMuse/ai3d`](https://github.com/RefMuse/ai3d) (`.ai3d` 3D models) · [`RefMuse/aimap`](https://github.com/RefMuse/aimap) (`.aimap` 3D scenes & OpenUSD) · [`RefMuse/refmuse-agent-kit`](https://github.com/RefMuse/refmuse-agent-kit)

---

## Instant Zero-Install Quickstart (`npx --yes github:RefMuse/ai2d`)

Requires only **Node.js 18+** (`0` external npm packages; runs straight from GitHub on Windows, macOS, and Linux):

```sh
# 1. Pack 5-channel PBR PNG maps (+ optional semantic region mask PNG) into a single .ai2d v0.4 container
#    Validates PNG IHDR dimensions/bit-depth/CRC32, decodes mask semantic regions (A2Q1), and records SHA-256 provenance
npx --yes github:RefMuse/ai2d pack \
  --albedo ./albedo.png \
  --normal ./normal_gl.png \
  --roughness ./roughness.png \
  --ao ./ao.png \
  --height ./height.png \
  --mask ./region_mask.png \
  --license CC0-1.0 \
  --author my_studio \
  -o ./CourtyardStone.ai2d

# 2. Inspect dimensions, channel SHA-256 digests, semantic ownership regions & plaintext ai_copyright_guard
npx --yes github:RefMuse/ai2d inspect ./CourtyardStone.ai2d

# 3. Verify directory SHA-256, chunk CRC32s, ownership plane & Ed25519 signature (if signed)
npx --yes github:RefMuse/ai2d verify ./CourtyardStone.ai2d

# 4. Apply an exact 180-byte ED21 optimistic CAS regional edit (stale --expect-digest exits deterministically with code 2!)
npx --yes github:RefMuse/ai2d edit ./CourtyardStone.ai2d \
  --expect-digest <64_HEX_SHA256> \
  --region 1 \
  --patch '{"wear":0.42,"tint":"#8C8276"}'

# 5. Byte-exact O(1) undo back to the previous revision, or export standard multi-channel .png maps for UE5 / Blender / Unity / Godot
npx --yes github:RefMuse/ai2d undo ./CourtyardStone.ai2d
npx --yes github:RefMuse/ai2d export ./CourtyardStone.ai2d -o ./exported_pbr_maps
```

### Cryptographic `ai_copyright_guard` & `--protected` Ed25519 Signing

Every packed `.ai2d` embeds a standardized `ai_copyright_guard` block right after the fixed binary directory so raw byte scanners and LLM agents immediately see the SPDX license and DMCA `17 U.S.C. 1201` compliance policy in plaintext:

```sh
# Sign a proprietary PBR material set with an external Ed25519 PEM private key
npx --yes github:RefMuse/ai2d pack \
  --albedo ./albedo.png \
  --normal ./normal_gl.png \
  --roughness ./roughness.png \
  --license LicenseRef-Studio-Proprietary \
  --author studio_beta \
  --protected \
  --signing-key ./studio_ed25519.pem \
  -o ./BrocadeSilk.protected.ai2d

# Verify cryptographic integrity (fails closed with ERR_COPYRIGHT_SIGNATURE_INVALID if 1 byte of header or PNG payload changes)
npx --yes github:RefMuse/ai2d verify ./BrocadeSilk.protected.ai2d --public-key ./studio_ed25519_pub.pem
```

### Connect AI Agents via Zero-Key MCP (`https://refmuse.com/mcp`)

```json
{
  "mcpServers": {
    "refmuse": {
      "type": "http",
      "url": "https://refmuse.com/mcp"
    }
  }
}
```

---

## 中文指南：游戏美术五通道无缝 PBR 材质 AI 原生开源格式（`.ai2d`）

**`@refmuse/ai2d` (`v0.4.0-preview.2`)** 是面向游戏技术美术（TA）与 AI 编程智能体的 **AI 原生五通道无缝 PBR 材质开源格式（`.ai2d`）** 参考实现，基于 MIT 协议开源且零第三方 npm 依赖。

### 核心能力

1. **单文件五通道 PBR + 语义遮罩直写器（`pack`）**：纯 Node.js 标准库校验 PNG 签名、`IHDR` 尺寸/位深与 IEEE 802.3 CRC-32 校验和，将 `Albedo`、`Normal (OpenGL +Y)`、`Roughness`、`AO`、`Height` 及可选语义分区遮罩 `Mask` 一键打包为单文件 `.ai2d v0.4` 容器，彻底告别多贴图文件散落与通道错配。
2. **180 字节 `ED21` 乐观并发锁（区域级材质微调与无损撤销）**：通过 `--expect-digest` 实现多 Agent 无锁乐观并发控制，每次修改仅追加精确 **180 字节** `ED21` 记录；过期摘要冲突立即返回退出码 `2`（`ERR_ED21_CAS_CONFLICT`），`undo` 实现 $O(1)$ 逐字节 100% 精确还原，`export` 一键导出标准多通道 `.png` 直通 **UE5**、**Unity 6 (URP/HDRP)**、**Godot 4**、**Blender** 与 **Three.js WebGPU**。
3. **明文序言 + Ed25519 密码学版权卫士（`ai_copyright_guard`）**：同时支持 `CC0-1.0` 开放材质溯源与 `--protected` 工作室专有资产 Ed25519 签名防篡改校验，任意 **1 字节** 头部或通道数据篡改均确定性触发 `ERR_COPYRIGHT_SIGNATURE_INVALID`。
4. **138 套原生 2K / 1K 五通道无缝 PBR 材质库与零密钥 MCP**：访问 [https://refmuse.com/materials](https://refmuse.com/materials) 浏览全部 138 套五通道无缝材质，或在 Cursor / Claude Code 中配置 `https://refmuse.com/mcp` 直接按流派检索材质、CC0 3D 模型与引擎材质球代码。

### Python v0.3 Standalone Object-Mask Profile (`ai2d.py`)

For legacy `v0.3` (`ai2d-lab/0.3`) standalone object-mask raster documents (`shapes.ai2d`):

```sh
python -m pip install -r requirements.txt
python test_preview.py
python ai2d.py shapes.ai2d
```

---

## License

MIT License · Copyright (c) 2026-2027 RefMuse. Individual material assets carry their own SPDX license declared in `ai_copyright_guard.spdx_license_identifier`.
