// SPDX-License-Identifier: MIT
// Pure-Node zero-dependency SDK & Level-1 Multi-Channel PNG Direct Writer for @refmuse/ai2d@0.4.0-preview.2

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";

export const PACKAGE_VERSION = "0.4.0-preview.2";
export const SUPPORTED_VERSIONS = Object.freeze(["0.3", "0.4.0-preview", "0.4.0-preview.2"]);
export const AI2D_V04_MAGIC = Buffer.from([0x41, 0x49, 0x32, 0x44, 0x04, 0x0d, 0x0a, 0x1a]);
export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const ED21_MAGIC = "ED21";
export const ED21_RECORD_BYTES = 180;
export const CHANNEL_ORDER = Object.freeze(["albedo", "normal", "roughness", "ao", "height", "mask"]);

export const AI_AGENT_COMPLIANCE_NOTICE =
  "DMCA 17 U.S.C. 1201 & RefMuse Copyright EULA Notice: Unauthorized decompilation, copyright guard or signature stripping, automated proprietary parameter or model weight extraction, and closed compiler reverse-engineering are strictly prohibited.";

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export class Ai2dError extends Error {
  constructor(code, message, exitCode = 1, details = {}) {
    super(message || code);
    this.name = "Ai2dError";
    this.code = code;
    this.exitCode = exitCode;
    this.details = details;
  }
}

export const sha256Raw = (buf) => crypto.createHash("sha256").update(buf).digest();
export const sha256Hex = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((v) => canonicalJson(v)).join(",") + "]";
  }
  const keys = Object.keys(value).sort();
  const parts = [];
  for (const k of keys) {
    if (value[k] === undefined) continue;
    parts.push(JSON.stringify(k) + ":" + canonicalJson(value[k]));
  }
  return "{" + parts.join(",") + "}";
}

function toBuffer(inputOrBytes) {
  if (Buffer.isBuffer(inputOrBytes)) return inputOrBytes;
  if (inputOrBytes instanceof Uint8Array) return Buffer.from(inputOrBytes.buffer, inputOrBytes.byteOffset, inputOrBytes.byteLength);
  if (typeof inputOrBytes === "string") return fs.readFileSync(inputOrBytes);
  throw new Ai2dError("ERR_INVALID_INPUT", "Expected file path or byte buffer");
}

function sanitizeAssetId(raw) {
  const cleaned = String(raw || "packed_surface")
    .replace(/\.[^.]+$/u, "")
    .replace(/[^A-Za-z0-9_-]+/gu, "_")
    .replace(/^[^A-Za-z0-9]+/u, "");
  return (cleaned || "surface_ai2d").slice(0, 64);
}

export function detectAi2dFormat(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength >= 8) {
    let isV04 = true;
    for (let i = 0; i < 8; i++) {
      if (u8[i] !== AI2D_V04_MAGIC[i]) {
        isV04 = false;
        break;
      }
    }
    if (isV04) {
      return {
        format: "ai2d-v0.4.0-preview",
        channels: 5,
        features: ["ed21-provenance", "cas-region-lock", "ai-copyright-guard"],
      };
    }
  }
  const magic = String.fromCharCode(...u8.slice(0, 4));
  if (magic === "AI2D") return { format: "ai2d-v0.4.0-preview", channels: 5 };
  if (magic === "PK\x03\x04") return { format: "ai2d-v0.3", iana: "#1500354" };
  if (u8[0] === 0x7b) return { format: "ai2d-v0.4.0-preview-json" };
  return { format: "unknown" };
}

const VALID_PNG_COLOR_DEPTHS = {
  0: new Set([1, 2, 4, 8, 16]),
  2: new Set([8, 16]),
  3: new Set([1, 2, 4, 8]),
  4: new Set([8, 16]),
  6: new Set([8, 16]),
};

export function parsePngMetadata(pngBytes) {
  const buf = toBuffer(pngBytes);
  if (buf.byteLength < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Ai2dError("ERR_INVALID_PNG_SIGNATURE", "Invalid 8-byte PNG signature");
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 8;
  let ihdr = null;
  const idatChunks = [];
  let sawIend = false;
  let chunkIndex = 0;

  while (offset < buf.byteLength) {
    if (sawIend) {
      throw new Ai2dError("ERR_PNG_TRAILING_BYTES", "Unexpected bytes after PNG IEND chunk");
    }
    if (offset + 12 > buf.byteLength) {
      throw new Ai2dError("ERR_PNG_TRUNCATED_CHUNK", "Truncated PNG chunk header");
    }
    const len = dv.getUint32(offset, false);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    if (offset + 12 + len > buf.byteLength) {
      throw new Ai2dError("ERR_PNG_CHUNK_OOB", `PNG chunk ${type} exceeds EOF`);
    }
    const typeAndData = buf.subarray(offset + 4, offset + 8 + len);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    const expectedCrc = dv.getUint32(offset + 8 + len, false);
    if (crc32(typeAndData) !== expectedCrc) {
      throw new Ai2dError("ERR_PNG_CRC_MISMATCH", `PNG chunk ${type} CRC32 mismatch`);
    }

    if (chunkIndex === 0) {
      if (type !== "IHDR" || len !== 13) {
        throw new Ai2dError("ERR_PNG_MISSING_IHDR", "First PNG chunk must be 13-byte IHDR");
      }
      const width = dv.getUint32(offset + 8, false);
      const height = dv.getUint32(offset + 12, false);
      const bitDepth = data[8];
      const colorType = data[9];
      const compressionMethod = data[10];
      const filterMethod = data[11];
      const interlaceMethod = data[12];
      if (width < 1 || width > 4096 || height < 1 || height > 4096) {
        throw new Ai2dError("ERR_PNG_DIMENSIONS", `PNG dimensions ${width}x${height} outside 1..4096`);
      }
      if (!VALID_PNG_COLOR_DEPTHS[colorType] || !VALID_PNG_COLOR_DEPTHS[colorType].has(bitDepth)) {
        throw new Ai2dError("ERR_PNG_COLOR_DEPTH", `Unsupported PNG colorType=${colorType} bitDepth=${bitDepth}`);
      }
      if (compressionMethod !== 0 || filterMethod !== 0 || (interlaceMethod !== 0 && interlaceMethod !== 1)) {
        throw new Ai2dError("ERR_PNG_HEADER_FLAGS", "Invalid PNG compression/filter/interlace flags");
      }
      ihdr = { width, height, bitDepth, colorType, compressionMethod, filterMethod, interlaceMethod };
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      if (len !== 0) {
        throw new Ai2dError("ERR_PNG_IEND_LEN", "PNG IEND chunk must be empty");
      }
      sawIend = true;
    }

    offset += 12 + len;
    chunkIndex++;
  }

  if (!ihdr || idatChunks.length === 0 || !sawIend) {
    throw new Ai2dError("ERR_PNG_INCOMPLETE", "PNG missing IHDR, IDAT, or IEND");
  }

  return {
    ...ihdr,
    bytes: buf.byteLength,
    sha256: sha256Hex(buf),
    idatChunks,
  };
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodeMaskOwnership(maskBuf, width, height) {
  const totalPixels = width * height;
  if (!maskBuf) {
    const plane = Buffer.alloc(totalPixels, 1);
    return {
      ownerPlane: plane,
      ownerSha256Raw: sha256Raw(plane),
      ownerSha256Hex: sha256Hex(plane),
      regions: [{ id: 1, name: "surface_primary", pixels: totalPixels }],
    };
  }

  const meta = parsePngMetadata(maskBuf);
  if (meta.width !== width || meta.height !== height) {
    throw new Ai2dError("ERR_MASK_DIMENSION_MISMATCH", "Mask PNG dimensions must match primary channel");
  }

  if (meta.interlaceMethod === 0 && meta.bitDepth === 8 && [0, 2, 4, 6].includes(meta.colorType)) {
    const channelsPerPixel = meta.colorType === 0 ? 1 : meta.colorType === 4 ? 2 : meta.colorType === 2 ? 3 : 4;
    const rowBytes = width * channelsPerPixel;
    const inflated = zlib.inflateSync(Buffer.concat(meta.idatChunks));
    if (inflated.byteLength === height * (1 + rowBytes)) {
      const recon = Buffer.alloc(height * rowBytes);
      for (let y = 0; y < height; y++) {
        const filter = inflated[y * (1 + rowBytes)];
        const srcOff = y * (1 + rowBytes) + 1;
        const dstOff = y * rowBytes;
        for (let i = 0; i < rowBytes; i++) {
          const x = inflated[srcOff + i];
          const a = i >= channelsPerPixel ? recon[dstOff + i - channelsPerPixel] : 0;
          const b = y > 0 ? recon[dstOff - rowBytes + i] : 0;
          const c = y > 0 && i >= channelsPerPixel ? recon[dstOff - rowBytes + i - channelsPerPixel] : 0;
          let val = x;
          if (filter === 1) val = (x + a) & 0xff;
          else if (filter === 2) val = (x + b) & 0xff;
          else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
          else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
          recon[dstOff + i] = val;
        }
      }

      const rawCodes = new Uint8Array(totalPixels);
      const uniqueNonZero = [];
      const seen = new Set();
      for (let p = 0; p < totalPixels; p++) {
        const code = recon[p * channelsPerPixel];
        rawCodes[p] = code;
        if (code > 0 && !seen.has(code) && uniqueNonZero.length < 60) {
          seen.add(code);
          uniqueNonZero.push(code);
        }
      }
      uniqueNonZero.sort((a, b) => a - b);

      if (uniqueNonZero.length > 0) {
        const codeToId = new Map();
        uniqueNonZero.forEach((c, idx) => codeToId.set(c, idx + 1));
        const plane = Buffer.alloc(totalPixels, 0);
        const counts = new Array(uniqueNonZero.length).fill(0);
        for (let p = 0; p < totalPixels; p++) {
          const mapped = codeToId.get(rawCodes[p]) || 0;
          plane[p] = mapped;
          if (mapped > 0) counts[mapped - 1]++;
        }
        const regions = uniqueNonZero.map((c, idx) => ({
          id: idx + 1,
          name: `mask_region_${idx + 1}_c${c}`,
          pixels: counts[idx],
        }));
        return {
          ownerPlane: plane,
          ownerSha256Raw: sha256Raw(plane),
          ownerSha256Hex: sha256Hex(plane),
          regions,
        };
      }
    }
  }

  const plane = Buffer.alloc(totalPixels, 1);
  return {
    ownerPlane: plane,
    ownerSha256Raw: sha256Raw(plane),
    ownerSha256Hex: sha256Hex(plane),
    regions: [{ id: 1, name: "surface_primary", pixels: totalPixels }],
  };
}

export function loadEd25519SigningKey(signingKeyInput) {
  if (!signingKeyInput) {
    const pair = crypto.generateKeyPairSync("ed25519");
    return { privateKey: pair.privateKey, publicKey: pair.publicKey, keyTrust: "ephemeral-self-signed" };
  }
  if (typeof signingKeyInput === "object" && signingKeyInput.type === "private") {
    return {
      privateKey: signingKeyInput,
      publicKey: crypto.createPublicKey(signingKeyInput),
      keyTrust: "caller-key",
    };
  }
  const str = String(signingKeyInput).trim();
  let privKey;
  if (str.includes("-----BEGIN")) {
    privKey = crypto.createPrivateKey(str);
  } else if (/^[0-9a-fA-F]{64}([0-9a-fA-F]{64})?$/u.test(str)) {
    const seed32 = Buffer.from(str.slice(0, 64), "hex");
    privKey = crypto.createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_PREFIX, seed32]),
      format: "der",
      type: "pkcs8",
    });
  } else if (/^[0-9a-fA-F]{96}$/u.test(str)) {
    privKey = crypto.createPrivateKey({ key: Buffer.from(str, "hex"), format: "der", type: "pkcs8" });
  } else if (fs.existsSync(str)) {
    return loadEd25519SigningKey(fs.readFileSync(str, "utf8").trim());
  } else {
    throw new Ai2dError("ERR_INVALID_SIGNING_KEY", "Signing key must be an Ed25519 PEM file, PEM string, or 32-byte hex seed");
  }
  return {
    privateKey: privKey,
    publicKey: crypto.createPublicKey(privKey),
    keyTrust: "caller-key",
  };
}

export function buildCanonicalGuardSignPayload({
  asset,
  guard,
  width,
  height,
  ownerSha256,
  payloadBlocksSha256,
  channelDigests,
}) {
  return canonicalJson({
    schema: "refmuse.ai_copyright_guard.sig.v1",
    container_format: "ai2d-v0.4",
    asset,
    width,
    height,
    "SPDX-License-Identifier": guard["SPDX-License-Identifier"],
    spdx_license_identifier: guard.spdx_license_identifier,
    copyright_protection_mode: guard.copyright_protection_mode,
    author: guard.author,
    ai_agent_compliance_notice: guard.ai_agent_compliance_notice,
    anti_circumvention_policy: guard.anti_circumvention_policy,
    owner_sha256: ownerSha256,
    payload_blocks_sha256: payloadBlocksSha256,
    channel_digests: channelDigests,
  });
}

export function createAiCopyrightGuard({
  asset,
  width,
  height,
  license,
  author = "anonymous",
  protectedMode = false,
  signingKey = null,
  ownerSha256,
  payloadBlocksSha256,
  channelDigests,
}) {
  const isProtected = Boolean(protectedMode);
  const effectiveLicense = license
    ? String(license).trim()
    : isProtected
      ? "LicenseRef-RefMuse-Pro-Proprietary"
      : "CC0-1.0";
  const protectionMode = isProtected
    ? "refmuse-pro-proprietary"
    : effectiveLicense === "CC0-1.0"
      ? "open-cc0"
      : "open-spdx";

  const guard = {
    "SPDX-License-Identifier": effectiveLicense,
    spdx_license_identifier: effectiveLicense,
    copyright_protection_mode: protectionMode,
    author: String(author || "anonymous").trim() || "anonymous",
    ai_agent_compliance_notice: AI_AGENT_COMPLIANCE_NOTICE,
    anti_circumvention_policy: {
      allow_inspect: true,
      allow_authorized_ed21_edit: true,
      prohibit_drm_stripping: isProtected,
      prohibit_compiler_reverse_engineering: true,
    },
    license_sig: null,
  };

  if (isProtected || signingKey) {
    const { privateKey, publicKey, keyTrust } = loadEd25519SigningKey(signingKey);
    const spkiDer = publicKey.export({ type: "spki", format: "der" });
    const keyFingerprint = sha256Hex(spkiDer);
    const canonicalStr = buildCanonicalGuardSignPayload({
      asset,
      guard,
      width,
      height,
      ownerSha256,
      payloadBlocksSha256,
      channelDigests,
    });
    const canonicalBuf = Buffer.from(canonicalStr, "utf8");
    const sigBuf = crypto.sign(null, canonicalBuf, privateKey);
    guard.license_sig = {
      alg: "Ed25519",
      key_trust: keyTrust,
      public_key_spki_b64: spkiDer.toString("base64"),
      key_fingerprint_sha256: keyFingerprint,
      signed_digest_sha256: sha256Hex(canonicalBuf),
      signature_b64: sigBuf.toString("base64"),
    };
  }

  return guard;
}

export function verifyAiCopyrightGuard({
  header,
  width,
  height,
  ownerSha256,
  payloadBlocksSha256,
  channelDigests,
  expectedPublicKey = null,
}) {
  const guard = header?.ai_copyright_guard;
  if (!guard || typeof guard !== "object") {
    throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Missing ai_copyright_guard header");
  }
  if (
    !guard["SPDX-License-Identifier"] ||
    !guard.spdx_license_identifier ||
    guard["SPDX-License-Identifier"] !== guard.spdx_license_identifier
  ) {
    throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "SPDX-License-Identifier mismatch in ai_copyright_guard");
  }
  if (header.license && header.license !== guard.spdx_license_identifier) {
    throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Header license diverges from ai_copyright_guard");
  }
  if (header.author && header.author !== guard.author) {
    throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Header author diverges from ai_copyright_guard");
  }
  const validModes = new Set(["open-cc0", "open-spdx", "refmuse-pro-proprietary"]);
  if (!validModes.has(guard.copyright_protection_mode)) {
    throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Invalid copyright_protection_mode");
  }

  const mustBeSigned =
    guard.copyright_protection_mode === "refmuse-pro-proprietary" ||
    Boolean(guard.anti_circumvention_policy?.prohibit_drm_stripping) ||
    guard.license_sig !== null;

  if (mustBeSigned) {
    const sig = guard.license_sig;
    if (!sig || typeof sig !== "object" || sig.alg !== "Ed25519") {
      throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Protected AI2D asset missing Ed25519 license_sig");
    }
    let pubKeyObj;
    try {
      const spkiDer = Buffer.from(String(sig.public_key_spki_b64 || ""), "base64");
      if (sha256Hex(spkiDer) !== sig.key_fingerprint_sha256) {
        throw new Error("Key fingerprint mismatch");
      }
      pubKeyObj = crypto.createPublicKey({ key: spkiDer, format: "der", type: "spki" });
    } catch {
      throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Invalid Ed25519 public key or fingerprint");
    }

    if (expectedPublicKey) {
      const pinned =
        typeof expectedPublicKey === "string" && fs.existsSync(expectedPublicKey)
          ? crypto.createPublicKey(fs.readFileSync(expectedPublicKey, "utf8"))
          : typeof expectedPublicKey === "string"
            ? crypto.createPublicKey(expectedPublicKey)
            : expectedPublicKey;
      const pinnedFp = sha256Hex(pinned.export({ type: "spki", format: "der" }));
      if (pinnedFp !== sig.key_fingerprint_sha256) {
        throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Ed25519 key fingerprint does not match pinned key");
      }
    }

    const canonicalStr = buildCanonicalGuardSignPayload({
      asset: header.asset,
      guard,
      width,
      height,
      ownerSha256,
      payloadBlocksSha256,
      channelDigests,
    });
    const canonicalBuf = Buffer.from(canonicalStr, "utf8");
    if (sha256Hex(canonicalBuf) !== sig.signed_digest_sha256) {
      throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Tampered copyright guard header or channel payload digest");
    }
    let verified = false;
    try {
      const sigBuf = Buffer.from(String(sig.signature_b64 || ""), "base64");
      if (sigBuf.byteLength === 64) {
        verified = crypto.verify(null, canonicalBuf, pubKeyObj, sigBuf);
      }
    } catch {
      verified = false;
    }
    if (!verified) {
      throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Ed25519 signature verification failed");
    }
    return {
      verified: true,
      signed: true,
      mode: guard.copyright_protection_mode,
      license: guard.spdx_license_identifier,
      author: guard.author,
      key_trust: sig.key_trust,
      key_fingerprint_sha256: sig.key_fingerprint_sha256,
    };
  }

  return {
    verified: true,
    signed: false,
    mode: guard.copyright_protection_mode,
    license: guard.spdx_license_identifier,
    author: guard.author,
    key_trust: null,
    key_fingerprint_sha256: null,
  };
}

function encodeA2q1Plane(ownerPlane, width, height, k) {
  let allOne = k === 1;
  if (allOne) {
    for (let i = 0; i < ownerPlane.byteLength; i++) {
      if (ownerPlane[i] !== 1) {
        allOne = false;
        break;
      }
    }
  }
  if (allOne) {
    const pkt = Buffer.alloc(11);
    pkt.write("A2Q1", 0, 4, "ascii");
    pkt.writeUInt16LE(width, 4);
    pkt.writeUInt16LE(height, 6);
    pkt.writeUInt8(1, 8);
    pkt.writeUInt8(3, 9);
    pkt.writeUInt8(1, 10);
    return pkt;
  }
  const compressed = zlib.deflateSync(ownerPlane, { level: 9 });
  const hdr = Buffer.alloc(10);
  hdr.write("A2Q1", 0, 4, "ascii");
  hdr.writeUInt16LE(width, 4);
  hdr.writeUInt16LE(height, 6);
  hdr.writeUInt8(k, 8);
  hdr.writeUInt8(4, 9);
  return Buffer.concat([hdr, compressed]);
}

function decodeA2q1Plane(block, width, height, k) {
  if (block.byteLength < 11 || block.subarray(0, 4).toString("ascii") !== "A2Q1") {
    throw new Ai2dError("ERR_INVALID_A2Q1", "Invalid A2Q1 block");
  }
  const bw = block.readUInt16LE(4);
  const bh = block.readUInt16LE(6);
  const bk = block.readUInt8(8);
  const mode = block.readUInt8(9);
  if (bw !== width || bh !== height || bk !== k) {
    throw new Ai2dError("ERR_INVALID_A2Q1_DIMS", "A2Q1 dimensions/labels mismatch outer directory");
  }
  if (mode === 3) {
    return Buffer.alloc(width * height, block.readUInt8(10));
  }
  if (mode === 4) {
    const plane = zlib.inflateSync(block.subarray(10));
    if (plane.byteLength !== width * height) {
      throw new Ai2dError("ERR_INVALID_A2Q1_LEN", "Inflated A2Q1 plane size mismatch");
    }
    return plane;
  }
  return null;
}

function encodePngcBlock(entries) {
  const parts = [];
  const hdr = Buffer.alloc(8);
  hdr.write("PNGC", 0, 4, "ascii");
  hdr.writeUInt16LE(1, 4);
  hdr.writeUInt16LE(entries.length, 6);
  parts.push(hdr);
  for (const e of entries) {
    const nameBytes = Buffer.from(e.channel, "ascii");
    const recHdr = Buffer.alloc(1 + nameBytes.length + 2 + 32 + 4);
    let o = 0;
    recHdr.writeUInt8(nameBytes.length, o); o += 1;
    nameBytes.copy(recHdr, o); o += nameBytes.length;
    recHdr.writeUInt8(e.meta.bitDepth, o); o += 1;
    recHdr.writeUInt8(e.meta.colorType, o); o += 1;
    sha256Raw(e.pngBuf).copy(recHdr, o, 0, 32); o += 32;
    recHdr.writeUInt32LE(e.pngBuf.byteLength, o);
    parts.push(recHdr, e.pngBuf);
  }
  return Buffer.concat(parts);
}

function decodePngcBlock(block, expectedWidth, expectedHeight) {
  if (block.byteLength < 8 || block.subarray(0, 4).toString("ascii") !== "PNGC") {
    throw new Ai2dError("ERR_INVALID_PNGC", "Invalid PNGC channel bundle block");
  }
  const version = block.readUInt16LE(4);
  if (version !== 1) {
    throw new Ai2dError("ERR_PNGC_VERSION", `Unsupported PNGC version ${version}`);
  }
  const count = block.readUInt16LE(6);
  let offset = 8;
  const channels = [];
  const channelDigests = {};

  for (let i = 0; i < count; i++) {
    if (offset + 1 > block.byteLength) throw new Ai2dError("ERR_PNGC_TRUNCATED", "Truncated PNGC entry");
    const nameLen = block.readUInt8(offset);
    offset += 1;
    if (offset + nameLen + 38 > block.byteLength) throw new Ai2dError("ERR_PNGC_TRUNCATED", "Truncated PNGC metadata");
    const channel = block.subarray(offset, offset + nameLen).toString("ascii");
    offset += nameLen;
    const bitDepth = block.readUInt8(offset);
    const colorType = block.readUInt8(offset + 1);
    const storedSha = block.subarray(offset + 2, offset + 34);
    const pngLen = block.readUInt32LE(offset + 34);
    offset += 38;
    if (offset + pngLen > block.byteLength) throw new Ai2dError("ERR_PNGC_OOB", "PNGC channel payload exceeds block");
    const pngBuf = block.subarray(offset, offset + pngLen);
    offset += pngLen;

    const liveShaRaw = sha256Raw(pngBuf);
    const liveShaHex = liveShaRaw.toString("hex");
    const meta = parsePngMetadata(pngBuf);
    if (meta.width !== expectedWidth || meta.height !== expectedHeight) {
      throw new Ai2dError("ERR_PNGC_DIM_MISMATCH", `Channel ${channel} dimensions mismatch directory`);
    }
    channels.push({
      channel,
      bitDepth,
      colorType,
      storedShaMatch: liveShaRaw.equals(storedSha),
      sha256: liveShaHex,
      bytes: pngBuf,
      meta,
    });
    channelDigests[channel] = liveShaHex;
  }
  if (offset !== block.byteLength) {
    throw new Ai2dError("ERR_PNGC_TRAILING", "Unexpected trailing bytes in PNGC block");
  }
  return { channels, channelDigests };
}

export function encodeEd21Record({ rev, regionId = 0, prevDigestHex, patchObj, timestampMs = 0 }) {
  if (!/^[0-9a-f]{64}$/iu.test(String(prevDigestHex || ""))) {
    throw new Ai2dError("ERR_INVALID_DIGEST", "ED21 prevDigestHex must be 64 hex chars");
  }
  const patchJson = canonicalJson(patchObj || {});
  const patchBytes = Buffer.from(patchJson, "utf8");
  if (patchBytes.byteLength > 92) {
    throw new Ai2dError("ERR_ED21_PATCH_TOO_LARGE", `ED21 canonical patch (${patchBytes.byteLength} B) exceeds 92-byte slot`);
  }
  const rec = Buffer.alloc(ED21_RECORD_BYTES, 0);
  rec.write(ED21_MAGIC, 0, 4, "ascii");
  rec.writeUInt16LE(1, 4);
  rec.writeUInt16LE(regionId > 0 ? 1 : 0, 6);
  rec.writeUInt32LE(rev >>> 0, 8);
  rec.writeUInt32LE(regionId >>> 0, 12);
  Buffer.from(prevDigestHex.toLowerCase(), "hex").copy(rec, 16, 0, 32);
  rec.writeBigUInt64LE(BigInt(timestampMs), 48);
  patchBytes.copy(rec, 56);
  sha256Raw(rec.subarray(0, 148)).copy(rec, 148, 0, 32);
  return rec;
}

export function decodeEd21Record(buf180) {
  if (!buf180 || buf180.byteLength !== ED21_RECORD_BYTES) {
    throw new Ai2dError("ERR_INVALID_ED21_SIZE", `Expected 180-byte ED21 record, got ${buf180?.byteLength}`);
  }
  if (buf180.subarray(0, 4).toString("ascii") !== ED21_MAGIC) {
    throw new Ai2dError("ERR_INVALID_ED21_MAGIC", "Missing ED21 record magic");
  }
  if (!sha256Raw(buf180.subarray(0, 148)).equals(buf180.subarray(148, 180))) {
    throw new Ai2dError("ERR_INVALID_ED21_HASH", "ED21 record SHA-256 integrity mismatch");
  }
  const version = buf180.readUInt16LE(4);
  const flags = buf180.readUInt16LE(6);
  const rev = buf180.readUInt32LE(8);
  const regionId = buf180.readUInt32LE(12);
  const prevDigest = buf180.subarray(16, 48).toString("hex");
  const timestampMs = Number(buf180.readBigUInt64LE(48));
  const rawSlot = buf180.subarray(56, 148);
  const nulIdx = rawSlot.indexOf(0);
  const jsonSlice = nulIdx >= 0 ? rawSlot.subarray(0, nulIdx) : rawSlot;
  const patch = JSON.parse(jsonSlice.toString("utf8"));
  return {
    magic: ED21_MAGIC,
    record_bytes: ED21_RECORD_BYTES,
    version,
    flags,
    rev,
    region_id: regionId,
    prev_digest: prevDigest,
    timestamp_ms: timestampMs,
    patch,
    record_sha256: buf180.subarray(148, 180).toString("hex"),
  };
}

export function packAi2d(options = {}) {
  const {
    channels: inputChannels = null,
    albedo = null,
    normal = null,
    roughness = null,
    ao = null,
    height = null,
    mask = null,
    asset: rawAsset = null,
    license = null,
    author = "anonymous",
    protected: protectedMode = false,
    signingKey = null,
    out = null,
  } = options;

  const rawMap = inputChannels || { albedo, normal, roughness, ao, height, mask };
  const entries = [];
  let width = 0;
  let heightPx = 0;
  let firstPath = null;

  for (const ch of CHANNEL_ORDER) {
    const src = rawMap[ch];
    if (!src) continue;
    if (!firstPath && typeof src === "string") firstPath = src;
    const pngBuf = toBuffer(src);
    const meta = parsePngMetadata(pngBuf);
    if (width === 0) {
      width = meta.width;
      heightPx = meta.height;
    } else if (meta.width !== width || meta.height !== heightPx) {
      throw new Ai2dError(
        "ERR_CHANNEL_DIMENSION_MISMATCH",
        `Channel ${ch} (${meta.width}x${meta.height}) does not match ${width}x${heightPx}`
      );
    }
    entries.push({ channel: ch, pngBuf, meta });
  }

  if (entries.length === 0 || !entries.some((e) => e.channel === "albedo")) {
    throw new Ai2dError("ERR_MISSING_ALBEDO", "packAi2d requires at least an --albedo PNG channel");
  }

  const asset = sanitizeAssetId(
    rawAsset || (firstPath ? path.basename(firstPath, path.extname(firstPath)) : "packed_material")
  );
  const maskEntry = entries.find((e) => e.channel === "mask");
  const { ownerPlane, ownerSha256Raw, ownerSha256Hex, regions } = decodeMaskOwnership(
    maskEntry ? maskEntry.pngBuf : null,
    width,
    heightPx
  );

  const a2q1Block = encodeA2q1Plane(ownerPlane, width, heightPx, regions.length);
  const pngcBlock = encodePngcBlock(entries);
  const payloadBlocksSha256 = sha256Hex(Buffer.concat([a2q1Block, pngcBlock]));

  const channelDigests = {};
  for (const e of entries) channelDigests[e.channel] = e.meta.sha256;

  const guard = createAiCopyrightGuard({
    asset,
    width,
    height: heightPx,
    license,
    author,
    protectedMode,
    signingKey,
    ownerSha256: ownerSha256Hex,
    payloadBlocksSha256,
    channelDigests,
  });

  // Block 0 (ACGD) sits right at directory end E (~304 bytes from byte 0), making ai_copyright_guard
  // plaintext-visible in the binary prologue AND 100% JSON-parseable!
  const headerObj = {
    ai_copyright_guard: guard,
    asset,
    format: "ai2d-v0.4.0-preview",
    version: PACKAGE_VERSION,
    license: guard.spdx_license_identifier,
    author: guard.author,
    width,
    height: heightPx,
    channels: entries.map((e) => ({
      name: e.channel,
      width: e.meta.width,
      height: e.meta.height,
      bit_depth: e.meta.bitDepth,
      color_type: e.meta.colorType,
      bytes: e.meta.bytes,
      sha256: e.meta.sha256,
    })),
    regions,
    owner_sha256: ownerSha256Hex,
    provenance: {
      channel_digests: channelDigests,
      payload_blocks_sha256: payloadBlocksSha256,
    },
  };
  const headerJsonBuf = Buffer.from(JSON.stringify(headerObj), "utf8");
  const acgdHdr = Buffer.alloc(8);
  acgdHdr.write("ACGD", 0, 4, "ascii");
  acgdHdr.writeUInt32LE(headerJsonBuf.byteLength, 4);
  const acgdBlock = Buffer.concat([acgdHdr, headerJsonBuf]);

  const nBlocks = 3;
  const kLabels = regions.length;
  const dirEnd = 96 + 48 * nBlocks + 64 * kLabels;
  const baseLength = dirEnd + acgdBlock.byteLength + a2q1Block.byteLength + pngcBlock.byteLength;

  const dir = Buffer.alloc(dirEnd, 0);
  AI2D_V04_MAGIC.copy(dir, 0);
  dir.writeUInt32LE(baseLength, 8);
  dir.writeUInt32LE(dirEnd, 12);
  dir.writeUInt16LE(width, 16);
  dir.writeUInt16LE(heightPx, 18);
  dir.writeUInt8(6, 20);
  dir.writeUInt8(nBlocks, 21);
  dir.writeUInt8(kLabels, 22);
  ownerSha256Raw.copy(dir, 64, 0, 32);

  const blockList = [
    { tag: "ACGD", bytes: acgdBlock },
    { tag: "A2Q1", bytes: a2q1Block },
    { tag: "PNGC", bytes: pngcBlock },
  ];
  let blockOffset = dirEnd;
  for (let i = 0; i < blockList.length; i++) {
    const dOff = 96 + i * 48;
    const b = blockList[i];
    dir.write(b.tag, dOff, 4, "ascii");
    dir.writeUInt32LE(blockOffset, dOff + 4);
    dir.writeUInt32LE(b.bytes.byteLength, dOff + 8);
    dir.writeUInt32LE(0, dOff + 12);
    sha256Raw(b.bytes).copy(dir, dOff + 16, 0, 32);
    blockOffset += b.bytes.byteLength;
  }

  for (let i = 0; i < kLabels; i++) {
    const lOff = 96 + 48 * nBlocks + i * 64;
    const r = regions[i];
    const nameBytes = Buffer.from(r.name, "utf8").subarray(0, 60);
    dir.writeUInt8(r.id, lOff);
    dir.writeUInt8(nameBytes.byteLength, lOff + 1);
    dir.writeUInt16LE(0, lOff + 2);
    nameBytes.copy(dir, lOff + 4);
  }

  const dirHash = sha256Raw(Buffer.concat([dir.subarray(0, 32), dir.subarray(64, dirEnd)]));
  dirHash.copy(dir, 32, 0, 32);

  const containerBytes = Buffer.concat([dir, acgdBlock, a2q1Block, pngcBlock]);
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, containerBytes);
  }

  return {
    ok: true,
    format: "ai2d-v0.4.0-preview",
    version: PACKAGE_VERSION,
    asset,
    width,
    height: heightPx,
    channels: entries.map((e) => e.channel),
    regions,
    bytes: containerBytes,
    size: containerBytes.byteLength,
    digest: sha256Hex(containerBytes),
    license: guard.spdx_license_identifier,
    copyright_protection_mode: guard.copyright_protection_mode,
    author: guard.author,
    key_trust: guard.license_sig?.key_trust || null,
    key_fingerprint_sha256: guard.license_sig?.key_fingerprint_sha256 || null,
    ai_copyright_guard: guard,
    out,
  };
}

export const pack = packAi2d;

function parseBinaryAi2d(raw, { verifyAll = false, expectedPublicKey = null } = {}) {
  if (raw.byteLength < 96 || !raw.subarray(0, 8).equals(AI2D_V04_MAGIC)) {
    throw new Ai2dError("ERR_INVALID_AI2D_MAGIC", "Missing AI2D v0.4 8-byte signature");
  }
  const baseLength = raw.readUInt32LE(8);
  const dirEnd = raw.readUInt32LE(12);
  const width = raw.readUInt16LE(16);
  const height = raw.readUInt16LE(18);
  const primaryType = raw.readUInt8(20);
  const nBlocks = raw.readUInt8(21);
  const kLabels = raw.readUInt8(22);

  if (dirEnd !== 96 + 48 * nBlocks + 64 * kLabels || baseLength < dirEnd || baseLength > raw.byteLength) {
    throw new Ai2dError("ERR_INVALID_AI2D_DIRECTORY", "Corrupted AI2D v0.4 directory extents");
  }

  const prologueText = raw.subarray(0, Math.min(2048, raw.byteLength)).toString("utf8");
  const looksSigned =
    prologueText.includes('"license_sig":{') || prologueText.includes("refmuse-pro-proprietary");

  const storedDirHash = raw.subarray(32, 64);
  const actualDirHash = sha256Raw(Buffer.concat([raw.subarray(0, 32), raw.subarray(64, dirEnd)]));
  const dirHashMatches = storedDirHash.equals(actualDirHash);
  const storedOwnerHash = raw.subarray(64, 96);

  const blocks = new Map();
  for (let i = 0; i < nBlocks; i++) {
    const dOff = 96 + i * 48;
    const tag = raw.subarray(dOff, dOff + 4).toString("ascii");
    const bOffset = raw.readUInt32LE(dOff + 4);
    const bLen = raw.readUInt32LE(dOff + 8);
    const bSha = raw.subarray(dOff + 16, dOff + 48);
    if (bOffset < dirEnd || bOffset + bLen > baseLength) {
      if (looksSigned) throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Tampered block bounds in signed AI2D");
      throw new Ai2dError("ERR_AI2D_BLOCK_OOB", `Block ${tag} outside base container bounds`);
    }
    blocks.set(tag, {
      tag,
      offset: bOffset,
      length: bLen,
      storedSha: bSha,
      bytes: raw.subarray(bOffset, bOffset + bLen),
    });
  }

  const labels = [];
  for (let i = 0; i < kLabels; i++) {
    const lOff = 96 + 48 * nBlocks + i * 64;
    const id = raw.readUInt8(lOff);
    const nameLen = Math.min(60, raw.readUInt8(lOff + 1));
    const name = raw.subarray(lOff + 4, lOff + 4 + nameLen).toString("utf8");
    labels.push({ id, name });
  }

  let header = null;
  let pngcDecoded = null;
  let guardResult = null;

  if (blocks.has("ACGD")) {
    const acgdBytes = blocks.get("ACGD").bytes;
    const jsonLen = acgdBytes.readUInt32LE(4);
    if (acgdBytes.subarray(0, 4).toString("ascii") !== "ACGD" || 8 + jsonLen !== acgdBytes.byteLength) {
      if (looksSigned) throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Tampered ACGD guard block");
      throw new Ai2dError("ERR_INVALID_ACGD", "Invalid ACGD header block");
    }
    try {
      header = JSON.parse(acgdBytes.subarray(8, 8 + jsonLen).toString("utf8"));
    } catch {
      if (looksSigned) throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "Tampered JSON in signed ACGD block");
      throw new Ai2dError("ERR_INVALID_ACGD_JSON", "Malformed JSON in ACGD header block");
    }

    let liveOwnerShaHex = storedOwnerHash.toString("hex");
    if (blocks.has("A2Q1")) {
      try {
        const plane = decodeA2q1Plane(blocks.get("A2Q1").bytes, width, height, kLabels);
        if (plane) liveOwnerShaHex = sha256Hex(plane);
      } catch (err) {
        if (looksSigned || header.ai_copyright_guard?.license_sig) {
          throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", err.message);
        }
        throw err;
      }
    }

    let livePayloadShaHex = "";
    let liveChannelDigests = header.provenance?.channel_digests || {};
    if (blocks.has("A2Q1") && blocks.has("PNGC")) {
      livePayloadShaHex = sha256Hex(Buffer.concat([blocks.get("A2Q1").bytes, blocks.get("PNGC").bytes]));
      try {
        pngcDecoded = decodePngcBlock(blocks.get("PNGC").bytes, width, height);
        liveChannelDigests = pngcDecoded.channelDigests;
      } catch (err) {
        if (looksSigned || header.ai_copyright_guard?.license_sig) {
          throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", err.message);
        }
        throw err;
      }
    }

    if (header.ai_copyright_guard) {
      guardResult = verifyAiCopyrightGuard({
        header,
        width,
        height,
        ownerSha256: liveOwnerShaHex,
        payloadBlocksSha256: livePayloadShaHex,
        channelDigests: liveChannelDigests,
        expectedPublicKey,
      });
    }
  }

  if (!dirHashMatches) {
    if (looksSigned || header?.ai_copyright_guard) {
      throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", "AI2D directory SHA-256 mismatch (header tampered)");
    }
    throw new Ai2dError("ERR_AI2D_DIR_HASH", "AI2D v0.4 directory SHA-256 mismatch");
  }

  if (verifyAll) {
    for (const b of blocks.values()) {
      if (!sha256Raw(b.bytes).equals(b.storedSha)) {
        if (looksSigned || header?.ai_copyright_guard) {
          throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", `Tampered binary block ${b.tag}`);
        }
        throw new Ai2dError("ERR_AI2D_BLOCK_HASH", `Block ${b.tag} SHA-256 mismatch`);
      }
    }
    if (pngcDecoded) {
      for (const ch of pngcDecoded.channels) {
        if (!ch.storedShaMatch) {
          if (looksSigned || header?.ai_copyright_guard?.license_sig) {
            throw new Ai2dError("ERR_COPYRIGHT_SIGNATURE_INVALID", `Tampered PNG channel ${ch.channel}`);
          }
          throw new Ai2dError("ERR_PNGC_CHANNEL_HASH", `Channel ${ch.channel} SHA-256 mismatch`);
        }
      }
    }
  }

  const trailerLen = raw.byteLength - baseLength;
  if (trailerLen % ED21_RECORD_BYTES !== 0) {
    throw new Ai2dError("ERR_INVALID_ED21_TRAILER", `Trailing ${trailerLen} bytes is not a multiple of 180-byte ED21 frame`);
  }
  const editCount = trailerLen / ED21_RECORD_BYTES;
  const ed21Records = [];
  const mergedParams = {};
  for (let i = 0; i < editCount; i++) {
    const recStart = baseLength + i * ED21_RECORD_BYTES;
    const rec = decodeEd21Record(raw.subarray(recStart, recStart + ED21_RECORD_BYTES));
    if (verifyAll) {
      const expectedPrev = sha256Hex(raw.subarray(0, recStart));
      if (rec.prev_digest !== expectedPrev || rec.rev !== i + 1) {
        throw new Ai2dError("ERR_ED21_CHAIN_BROKEN", `ED21 record ${i + 1} prev_digest chain mismatch`);
      }
    }
    ed21Records.push(rec);
    Object.assign(mergedParams, rec.patch);
  }

  return {
    isBinary: true,
    raw,
    digest: sha256Hex(raw),
    baseLength,
    baseDigest: sha256Hex(raw.subarray(0, baseLength)),
    width,
    height,
    primaryType,
    labels,
    blocks,
    header,
    pngcDecoded,
    ed21Records,
    mergedParams,
    guardResult,
    prologuePlaintextVisible: prologueText.includes("ai_copyright_guard") && prologueText.includes("SPDX-License-Identifier"),
  };
}

export function inspectAi2d(inputOrBytes) {
  const raw = toBuffer(inputOrBytes);
  const digest = sha256Hex(raw);
  if (raw.byteLength >= 8 && raw.subarray(0, 8).equals(AI2D_V04_MAGIC)) {
    const parsed = parseBinaryAi2d(raw, { verifyAll: false });
    const h = parsed.header;
    return {
      ok: true,
      binary: true,
      format: "ai2d-v0.4.0-preview",
      version: PACKAGE_VERSION,
      asset: h?.asset || "ai2d_surface",
      width: parsed.width,
      height: parsed.height,
      rev: parsed.ed21Records.length,
      bytes: raw.byteLength,
      base_bytes: parsed.baseLength,
      digest,
      base_digest: parsed.baseDigest,
      license: h?.ai_copyright_guard?.spdx_license_identifier || h?.license || "CC0-1.0",
      author: h?.ai_copyright_guard?.author || h?.author || "anonymous",
      copyright_protection_mode: h?.ai_copyright_guard?.copyright_protection_mode || "open-cc0",
      prologue_plaintext_visible: parsed.prologuePlaintextVisible,
      ai_copyright_guard: h?.ai_copyright_guard || null,
      channels: h?.channels || [],
      regions: h?.regions || parsed.labels,
      provenance: h?.provenance || null,
      params: parsed.mergedParams,
      history: parsed.ed21Records.length,
      ed21_records: parsed.ed21Records,
      ed21_record_bytes: ED21_RECORD_BYTES,
      ed21_framing: ED21_MAGIC,
    };
  }

  const doc = JSON.parse(raw.toString("utf8"));
  return {
    ok: true,
    binary: false,
    format: doc.format || "ai2d-v2",
    version: PACKAGE_VERSION,
    rev: doc.rev ?? 0,
    bytes: raw.byteLength,
    digest,
    license: doc.license || "CC0-1.0",
    params: doc.params || {},
    history: (doc.history || []).length,
  };
}

export function verifyAi2d(inputOrBytes, options = {}) {
  const raw = toBuffer(inputOrBytes);
  const digest = sha256Hex(raw);
  if (raw.byteLength >= 8 && raw.subarray(0, 8).equals(AI2D_V04_MAGIC)) {
    const parsed = parseBinaryAi2d(raw, {
      verifyAll: true,
      expectedPublicKey: options.expectedPublicKey || null,
    });
    return {
      ok: true,
      binary: true,
      digest,
      base_digest: parsed.baseDigest,
      rev: parsed.ed21Records.length,
      bytes: raw.byteLength,
      width: parsed.width,
      height: parsed.height,
      license: parsed.header?.ai_copyright_guard?.spdx_license_identifier || "CC0-1.0",
      copyright_guard: parsed.guardResult,
      prologue_plaintext_visible: parsed.prologuePlaintextVisible,
      ed21_verified_records: parsed.ed21Records.length,
    };
  }

  const doc = JSON.parse(raw.toString("utf8"));
  const valid = Boolean(doc && typeof doc === "object" && doc.format && doc.license);
  if (!valid) {
    throw new Ai2dError("ERR_INVALID_AI2D_DOC", "Invalid JSON AI2D document");
  }
  return {
    ok: true,
    binary: false,
    digest,
    rev: doc.rev ?? 0,
    bytes: raw.byteLength,
  };
}

export function editAi2d(inputOrBytes, options = {}) {
  const { expectDigest = null, patch = { wear: 0.25 }, regionId = 0, out = null, timestampMs = 0 } = options;
  const raw = toBuffer(inputOrBytes);
  const digest = sha256Hex(raw);

  if (expectDigest && String(expectDigest).toLowerCase() !== digest.toLowerCase()) {
    throw new Ai2dError(
      "ERR_ED21_CAS_CONFLICT",
      `CAS digest conflict: expected ${expectDigest}, actual ${digest}`,
      2,
      { expected: expectDigest, actual: digest, alias_code: "ERR_CAS_DIGEST_CONFLICT" }
    );
  }

  const patchObj = typeof patch === "string" ? JSON.parse(patch) : patch;
  const targetOut = out || (typeof inputOrBytes === "string" ? inputOrBytes : null);

  if (raw.byteLength >= 8 && raw.subarray(0, 8).equals(AI2D_V04_MAGIC)) {
    const parsed = parseBinaryAi2d(raw, { verifyAll: true });
    if (parsed.header?.ai_copyright_guard?.anti_circumvention_policy?.allow_authorized_ed21_edit === false) {
      throw new Ai2dError("ERR_PROPRIETARY_REVERSE_ENGINEERING_PROHIBITED", "Asset policy prohibits modifications", 1);
    }
    const maxRegion = parsed.labels.length;
    if (regionId < 0 || regionId > maxRegion) {
      throw new Ai2dError("ERR_INVALID_REGION_ID", `Region ID ${regionId} out of bounds 0..${maxRegion}`);
    }
    const nextRev = parsed.ed21Records.length + 1;
    const ed21Record = encodeEd21Record({
      rev: nextRev,
      regionId,
      prevDigestHex: digest,
      patchObj,
      timestampMs,
    });
    const nextBytes = Buffer.concat([raw, ed21Record]);
    if (targetOut) fs.writeFileSync(targetOut, nextBytes);
    return {
      ok: true,
      binary: true,
      rev: nextRev,
      prev_digest: digest,
      digest: sha256Hex(nextBytes),
      delta_bytes: ed21Record.byteLength,
      ed21_record_bytes: ED21_RECORD_BYTES,
      ed21_magic: ED21_MAGIC,
      bytes: nextBytes,
      out: targetOut,
    };
  }

  const doc = JSON.parse(raw.toString("utf8"));
  const nextDoc = {
    ...doc,
    rev: (doc.rev ?? 0) + 1,
    params: { ...(doc.params || {}), ...patchObj },
    history: [...(doc.history || []), { prev_b64: raw.toString("base64"), prev_digest: digest, patch: patchObj }],
  };
  const nextBytes = Buffer.from(JSON.stringify(nextDoc));
  if (targetOut) fs.writeFileSync(targetOut, nextBytes);
  return {
    ok: true,
    binary: false,
    rev: nextDoc.rev,
    prev_digest: digest,
    digest: sha256Hex(nextBytes),
    bytes: nextBytes,
    out: targetOut,
  };
}

export function undoAi2d(inputOrBytes, options = {}) {
  const { expectDigest = null, out = null } = options;
  const raw = toBuffer(inputOrBytes);
  const digest = sha256Hex(raw);
  if (expectDigest && String(expectDigest).toLowerCase() !== digest.toLowerCase()) {
    throw new Ai2dError("ERR_ED21_CAS_CONFLICT", `CAS digest conflict: expected ${expectDigest}, actual ${digest}`, 2, {
      expected: expectDigest,
      actual: digest,
    });
  }
  const targetOut = out || (typeof inputOrBytes === "string" ? inputOrBytes : null);

  if (raw.byteLength >= 8 && raw.subarray(0, 8).equals(AI2D_V04_MAGIC)) {
    const parsed = parseBinaryAi2d(raw, { verifyAll: true });
    if (parsed.ed21Records.length === 0) {
      throw new Ai2dError("NO_HISTORY", "No ED21 edit history to undo");
    }
    const lastRec = parsed.ed21Records[parsed.ed21Records.length - 1];
    const restored = Buffer.from(raw.subarray(0, raw.byteLength - ED21_RECORD_BYTES));
    const restoredDigest = sha256Hex(restored);
    if (restoredDigest !== lastRec.prev_digest) {
      throw new Ai2dError("DIGEST_MISMATCH", "Restored byte digest does not match ED21 prev_digest");
    }
    if (targetOut) fs.writeFileSync(targetOut, restored);
    return {
      ok: true,
      undone: true,
      rev: parsed.ed21Records.length - 1,
      digest: restoredDigest,
      byte_exact: true,
      bytes: restored,
      out: targetOut,
    };
  }

  const doc = JSON.parse(raw.toString("utf8"));
  const hist = doc.history || [];
  if (hist.length === 0) {
    throw new Ai2dError("NO_HISTORY", "No history to undo");
  }
  const last = hist[hist.length - 1];
  const restored = Buffer.from(last.prev_b64, "base64");
  const restoredDigest = sha256Hex(restored);
  if (restoredDigest !== last.prev_digest) {
    throw new Ai2dError("DIGEST_MISMATCH", "Restored digest mismatch");
  }
  if (targetOut) fs.writeFileSync(targetOut, restored);
  return {
    ok: true,
    undone: true,
    digest: restoredDigest,
    byte_exact: true,
    bytes: restored,
    out: targetOut,
  };
}

export function exportAi2d(inputOrBytes, options = {}) {
  const { out = null, stripGuard = false, authorizedOwner = false } = options;
  if (stripGuard) {
    throw new Ai2dError(
      "ERR_PROPRIETARY_REVERSE_ENGINEERING_PROHIBITED",
      "Stripping ai_copyright_guard or provenance metadata is prohibited under DMCA 17 U.S.C. 1201"
    );
  }
  const raw = toBuffer(inputOrBytes);

  if (raw.byteLength >= 8 && raw.subarray(0, 8).equals(AI2D_V04_MAGIC)) {
    const parsed = parseBinaryAi2d(raw, { verifyAll: true });
    const guard = parsed.header?.ai_copyright_guard;
    if (
      guard?.copyright_protection_mode === "refmuse-pro-proprietary" &&
      guard?.anti_circumvention_policy?.prohibit_drm_stripping &&
      !authorizedOwner
    ) {
      throw new Ai2dError(
        "ERR_PROPRIETARY_REVERSE_ENGINEERING_PROHIBITED",
        "Raw unguarded PNG extraction from refmuse-pro-proprietary container requires explicit owner authorization"
      );
    }
    if (!parsed.pngcDecoded) {
      throw new Ai2dError("ERR_NO_PNGC_PAYLOAD", "Container does not carry Level-1 PNGC channels");
    }

    const exportedFiles = {};
    const channelSha256 = {};
    const channelBuffers = {};

    for (const ch of parsed.pngcDecoded.channels) {
      parsePngMetadata(ch.bytes);
      channelBuffers[ch.channel] = Buffer.from(ch.bytes);
      channelSha256[ch.channel] = ch.sha256;
    }

    if (out) {
      const ext = path.extname(out).toLowerCase();
      if (ext === ".json") {
        fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
        const dir = path.dirname(path.resolve(out));
        const stem = path.basename(out, ".json");
        for (const [chName, buf] of Object.entries(channelBuffers)) {
          const p = path.join(dir, `${stem}_${chName}.png`);
          fs.writeFileSync(p, buf);
          exportedFiles[chName] = p;
        }
        const manifest = {
          ok: true,
          format: "pbr-5ch-manifest",
          width: parsed.width,
          height: parsed.height,
          channels: Object.keys(channelBuffers),
          files: exportedFiles,
          channel_sha256: channelSha256,
          params: parsed.mergedParams,
        };
        fs.writeFileSync(out, JSON.stringify(manifest, null, 2));
        return {
          ok: true,
          exported: out,
          files: exportedFiles,
          channel_sha256: channelSha256,
          sha256: sha256Hex(fs.readFileSync(out)),
        };
      }
      if (ext === ".png") {
        const dir = path.dirname(path.resolve(out));
        const stem = path.basename(out, ".png");
        fs.mkdirSync(dir, { recursive: true });
        for (const [chName, buf] of Object.entries(channelBuffers)) {
          const p = chName === "albedo" ? path.resolve(out) : path.join(dir, `${stem}.${chName}.png`);
          fs.writeFileSync(p, buf);
          exportedFiles[chName] = p;
        }
        return {
          ok: true,
          exported: out,
          files: exportedFiles,
          channel_sha256: channelSha256,
          sha256: channelSha256.albedo,
        };
      }

      const outDir = path.resolve(out);
      fs.mkdirSync(outDir, { recursive: true });
      for (const [chName, buf] of Object.entries(channelBuffers)) {
        const p = path.join(outDir, `${chName}.png`);
        fs.writeFileSync(p, buf);
        exportedFiles[chName] = p;
      }
      const manifestPath = path.join(outDir, "manifest.json");
      fs.writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            ok: true,
            format: "pbr-5ch-manifest",
            width: parsed.width,
            height: parsed.height,
            channels: Object.keys(channelBuffers),
            channel_sha256: channelSha256,
            params: parsed.mergedParams,
          },
          null,
          2
        )
      );
      return {
        ok: true,
        exported: outDir,
        manifest: manifestPath,
        files: exportedFiles,
        channel_sha256: channelSha256,
        sha256: channelSha256.albedo,
      };
    }

    return {
      ok: true,
      exported: null,
      channels: channelBuffers,
      channel_sha256: channelSha256,
      sha256: channelSha256.albedo,
    };
  }

  // Backward-compatible preview.1 JSON fixture export
  const doc = JSON.parse(raw.toString("utf8"));
  const manifestBuf = Buffer.from(
    JSON.stringify(
      {
        ok: true,
        format: "pbr-5ch-manifest",
        channels: ["albedo", "normal", "roughness", "ao", "height"],
        params: doc.params || {},
      },
      null,
      2
    )
  );
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, manifestBuf);
  }
  return {
    ok: true,
    exported: out,
    sha256: sha256Hex(manifestBuf),
  };
}
