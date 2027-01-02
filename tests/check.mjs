// SPDX-License-Identifier: MIT
// Baseline self-check suite for @refmuse/ai2d@0.4.0-preview.2

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import {
  PACKAGE_VERSION,
  PNG_SIGNATURE,
  ED21_RECORD_BYTES,
  crc32,
  detectAi2dFormat,
  packAi2d,
  inspectAi2d,
  verifyAi2d,
  editAi2d,
  undoAi2d,
  exportAi2d,
  sha256Hex,
} from "../index.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makePngChunk(type, dataBuf) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, dataBuf])), 0);
  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

function synthesizePng(width, height, colorType, pixelFn) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const ch = colorType === 0 ? 1 : colorType === 2 ? 3 : 4;
  const raw = Buffer.alloc(height * (1 + width * ch));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * ch);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const px = pixelFn(x, y);
      for (let c = 0; c < ch; c++) {
        raw[rowStart + 1 + x * ch + c] = px[c] & 0xff;
      }
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

assert.equal(PACKAGE_VERSION, "0.4.0-preview.2");

// 1. Frozen IANA v0.3 SPEC.md hash preservation
assert.equal(
  sha256Hex(fs.readFileSync(path.join(pkgRoot, "SPEC.md"))),
  "d50cc5cd3888b0e91f0c60602559399cddb0a25b4b8210f91974108151ef3822"
);
assert.equal(
  sha256Hex(fs.readFileSync(path.join(pkgRoot, "v0.3", "SPEC.md"))),
  "d50cc5cd3888b0e91f0c60602559399cddb0a25b4b8210f91974108151ef3822"
);

// 2. Legacy preview.1 JSON fixture compatibility
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai2d_check_"));
try {
  const tileSrc = path.join(pkgRoot, "examples", "tile.ai2d");
  const tileWork = path.join(tmpDir, "tile.ai2d");
  fs.copyFileSync(tileSrc, tileWork);
  const origSha = sha256Hex(fs.readFileSync(tileWork));
  assert.equal(inspectAi2d(tileWork).digest, origSha);
  assert.equal(verifyAi2d(tileWork).ok, true);
  const edLegacy = editAi2d(tileWork, { expectDigest: origSha, patch: { wear: 0.25 } });
  assert.equal(edLegacy.rev, 1);
  assert.throws(() => editAi2d(tileWork, { expectDigest: origSha, patch: { wear: 0.6 } }), {
    code: "ERR_ED21_CAS_CONFLICT",
  });
  assert.equal(undoAi2d(tileWork).digest, origSha);

  // 3. Level-1 Multi-Channel PNG pack -> inspect -> verify -> 180-byte ED21 edit -> CAS conflict -> undo -> export
  const albedo = synthesizePng(16, 16, 2, (x, y) => [120 + x, 100 + y, 90]);
  const normal = synthesizePng(16, 16, 2, () => [128, 128, 255]);
  const roughness = synthesizePng(16, 16, 0, (x) => [140 + x]);
  const ao = synthesizePng(16, 16, 0, () => [240]);
  const height = synthesizePng(16, 16, 0, (x, y) => [(x + y) * 4]);
  const mask = synthesizePng(16, 16, 0, (x) => [x < 8 ? 64 : 192]);

  const packedPath = path.join(tmpDir, "stone.ai2d");
  const packed = packAi2d({
    channels: { albedo, normal, roughness, ao, height, mask },
    asset: "stone_pbr",
    license: "CC0-1.0",
    author: "refmuse_test",
    out: packedPath,
  });
  assert.equal(detectAi2dFormat(packed.bytes).format, "ai2d-v0.4.0-preview");
  assert.equal(packed.regions.length, 2);
  const ins = inspectAi2d(packedPath);
  assert.equal(ins.prologue_plaintext_visible, true);
  assert.equal(ins.ai_copyright_guard["SPDX-License-Identifier"], "CC0-1.0");
  assert.equal(verifyAi2d(packedPath).ok, true);

  const ed = editAi2d(packedPath, { expectDigest: packed.digest, patch: { wear: 0.35 }, regionId: 1 });
  assert.equal(ed.delta_bytes, ED21_RECORD_BYTES);
  assert.equal(ed.ed21_record_bytes, 180);
  assert.equal(ed.ed21_magic, "ED21");
  assert.throws(() => editAi2d(packedPath, { expectDigest: packed.digest, patch: { wear: 0.9 } }), {
    code: "ERR_ED21_CAS_CONFLICT",
  });

  const un = undoAi2d(packedPath);
  assert.equal(un.digest, packed.digest);

  const expDir = path.join(tmpDir, "exported");
  const exp = exportAi2d(packedPath, { out: expDir });
  assert.equal(exp.channel_sha256.albedo, sha256Hex(albedo));
  assert.equal(exp.channel_sha256.normal, sha256Hex(normal));

  // 4. Protected Ed25519 signature + tamper fail-closed check
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const prot = packAi2d({
    channels: { albedo, normal },
    asset: "stone_pro",
    author: "studio_beta",
    protected: true,
    signingKey: pem,
  });
  assert.equal(verifyAi2d(prot.bytes).copyright_guard.signed, true);
  const tampered = Buffer.from(prot.bytes);
  tampered[tampered.length - 16] ^= 0x01;
  assert.throws(() => verifyAi2d(tampered), { code: "ERR_COPYRIGHT_SIGNATURE_INVALID" });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(JSON.stringify({ ok: true, package: "@refmuse/ai2d", version: PACKAGE_VERSION }));
