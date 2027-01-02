#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Pure-Node zero-dependency CLI for @refmuse/ai2d@0.4.0-preview.1
// Supports: inspect, verify, edit (--expect-digest CAS exit code 2), undo (byte-exact), export-maps
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function readDoc(filePath) {
  const raw = fs.readFileSync(filePath);
  const digest = sha256(raw);
  const doc = JSON.parse(raw.toString("utf8"));
  return { raw, digest, doc };
}

function usage() {
  console.log("Usage: ai2d <inspect|verify|edit|undo|export-maps> <file.ai2d> [--expect-digest <sha256>] [--patch <json>] [--out <file>]");
}

const args = process.argv.slice(2);
const cmd = args[0];
const file = args[1];
if (!cmd || cmd === "--help" || cmd === "-h") {
  usage();
  process.exit(0);
}
if (!file || !fs.existsSync(file)) {
  console.error(JSON.stringify({ ok: false, error: "ENOENT", file: file || null }));
  process.exit(1);
}

const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};

const { raw, digest, doc } = readDoc(file);

if (cmd === "inspect") {
  console.log(JSON.stringify({ ok: true, format: doc.format || "ai2d-v2", version: "0.4.0-preview.1", rev: doc.rev ?? 0, bytes: raw.byteLength, digest, license: doc.license || "CC0-1.0", history: (doc.history || []).length }, null, 2));
  process.exit(0);
}

if (cmd === "verify") {
  const valid = Boolean(doc && typeof doc === "object" && doc.format && doc.license);
  console.log(JSON.stringify({ ok: valid, digest, rev: doc.rev ?? 0, bytes: raw.byteLength }, null, 2));
  process.exit(valid ? 0 : 1);
}

if (cmd === "edit") {
  const expect = flag("--expect-digest");
  if (expect && expect.toLowerCase() !== digest.toLowerCase()) {
    console.error(JSON.stringify({ ok: false, error: "ERR_ED21_CAS_CONFLICT", expected: expect, actual: digest }));
    process.exit(2);
  }
  const patchRaw = flag("--patch") || '{"wear":0.25}';
  const patchObj = JSON.parse(patchRaw);
  const outPath = flag("--out") || file;
  const nextDoc = {
    ...doc,
    rev: (doc.rev ?? 0) + 1,
    params: { ...(doc.params || {}), ...patchObj },
    history: [...(doc.history || []), { prev_b64: raw.toString("base64"), prev_digest: digest, patch: patchObj }],
  };
  const nextBytes = Buffer.from(JSON.stringify(nextDoc));
  fs.writeFileSync(outPath, nextBytes);
  console.log(JSON.stringify({ ok: true, rev: nextDoc.rev, prev_digest: digest, digest: sha256(nextBytes), out: outPath }, null, 2));
  process.exit(0);
}

if (cmd === "undo") {
  const hist = doc.history || [];
  if (hist.length === 0) {
    console.error(JSON.stringify({ ok: false, error: "NO_HISTORY" }));
    process.exit(1);
  }
  const last = hist[hist.length - 1];
  const restored = Buffer.from(last.prev_b64, "base64");
  const restoredDigest = sha256(restored);
  if (restoredDigest !== last.prev_digest) {
    console.error(JSON.stringify({ ok: false, error: "DIGEST_MISMATCH" }));
    process.exit(1);
  }
  const outPath = flag("--out") || file;
  fs.writeFileSync(outPath, restored);
  console.log(JSON.stringify({ ok: true, undone: true, digest: restoredDigest, byte_exact: true, out: outPath }, null, 2));
  process.exit(0);
}

if (cmd === "export-maps") {
  const outPath = flag("--out") || (path.basename(file, ".ai2d") + ("ai2d" === "ai3d" ? ".glb" : ".json"));
  if ("ai2d" === "ai3d") {
    // Minimal valid glTF 2.0 binary header + JSON
    const gltf = JSON.stringify({ asset: { version: "2.0", generator: "@refmuse/ai3d@0.4.0-preview.1", copyright: doc.license || "CC0-1.0" }, scenes: [{ nodes: [] }], scene: 0 });
    const jBuf = Buffer.from(gltf + " ".repeat((4 - (gltf.length % 4)) % 4));
    const hdr = Buffer.alloc(12);
    hdr.write("glTF", 0, 4, "ascii");
    hdr.writeUInt32LE(2, 4);
    hdr.writeUInt32LE(12 + 8 + jBuf.length, 8);
    const jHdr = Buffer.alloc(8);
    jHdr.writeUInt32LE(jBuf.length, 0);
    jHdr.write("JSON", 4, 4, "ascii");
    fs.writeFileSync(outPath, Buffer.concat([hdr, jHdr, jBuf]));
  } else {
    fs.writeFileSync(outPath, JSON.stringify({ ok: true, format: "pbr-5ch-manifest", channels: ["albedo", "normal", "roughness", "ao", "height"], params: doc.params || {} }, null, 2));
  }
  console.log(JSON.stringify({ ok: true, exported: outPath, sha256: sha256(fs.readFileSync(outPath)) }, null, 2));
  process.exit(0);
}

usage();
process.exit(1);
