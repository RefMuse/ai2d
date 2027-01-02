#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Pure-Node zero-dependency CLI for @refmuse/ai2d@0.4.0-preview.2

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PACKAGE_VERSION,
  Ai2dError,
  packAi2d,
  inspectAi2d,
  verifyAi2d,
  editAi2d,
  undoAi2d,
  exportAi2d,
} from "../index.mjs";

function parseArgs(argv) {
  const positionals = [];
  const flags = new Map();
  const booleans = new Set(["--protected", "--strip-guard", "--authorized-owner", "--help", "-h"]);

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (booleans.has(a)) {
      flags.set(a, true);
    } else if (a.startsWith("-") && i + 1 < argv.length) {
      flags.set(a, argv[++i]);
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

function usage() {
  console.log(
    [
      `Usage: ai2d (@refmuse/ai2d@${PACKAGE_VERSION})`,
      "  ai2d pack --albedo <png> [--normal <png> --roughness <png> --ao <png> --height <png> --mask <png>] --license <SPDX> [--author <id>] [--protected] [--signing-key <pem-or-hex>] -o <out.ai2d>",
      "  ai2d inspect <file.ai2d>",
      "  ai2d verify <file.ai2d> [--public-key <pem>]",
      "  ai2d edit <file.ai2d> [--expect-digest <sha256>] [--patch <json>] [--region <id>] [-o|--out <file.ai2d>]",
      "  ai2d undo <file.ai2d> [--expect-digest <sha256>] [-o|--out <file.ai2d>]",
      "  ai2d export|export-maps <file.ai2d> [-o|--out <dir-or-file>]",
    ].join("\n")
  );
}

export function runCli(argv = process.argv.slice(2)) {
  const { positionals, flags } = parseArgs(argv);
  const cmd = positionals[0];

  if (!cmd || flags.has("--help") || flags.has("-h")) {
    usage();
    return 0;
  }

  try {
    if (cmd === "pack") {
      const albedo = flags.get("--albedo");
      if (!albedo || !fs.existsSync(albedo)) {
        console.error(JSON.stringify({ ok: false, error: "ENOENT", channel: "albedo", file: albedo || null }));
        return 1;
      }
      const outPath = flags.get("-o") || flags.get("--out") || albedo.replace(/\.png$/iu, "") + ".ai2d";
      const res = packAi2d({
        albedo,
        normal: flags.get("--normal") || null,
        roughness: flags.get("--roughness") || null,
        ao: flags.get("--ao") || null,
        height: flags.get("--height") || null,
        mask: flags.get("--mask") || null,
        asset: flags.get("--asset") || null,
        license: flags.get("--license") || null,
        author: flags.get("--author") || "anonymous",
        protected: Boolean(flags.get("--protected")),
        signingKey: flags.get("--signing-key") || null,
        out: outPath,
      });
      console.log(
        JSON.stringify(
          {
            ok: true,
            format: res.format,
            version: res.version,
            asset: res.asset,
            width: res.width,
            height: res.height,
            channels: res.channels,
            regions: res.regions.length,
            out: outPath,
            bytes: res.size,
            digest: res.digest,
            license: res.license,
            copyright_protection_mode: res.copyright_protection_mode,
            author: res.author,
            key_trust: res.key_trust,
            key_fingerprint_sha256: res.key_fingerprint_sha256,
          },
          null,
          2
        )
      );
      return 0;
    }

    const file = positionals[1] || flags.get("--input");
    if (!file || !fs.existsSync(file)) {
      console.error(JSON.stringify({ ok: false, error: "ENOENT", file: file || null }));
      return 1;
    }

    if (cmd === "inspect") {
      console.log(JSON.stringify(inspectAi2d(file), null, 2));
      return 0;
    }

    if (cmd === "verify") {
      const res = verifyAi2d(file, { expectedPublicKey: flags.get("--public-key") || null });
      console.log(JSON.stringify(res, null, 2));
      return 0;
    }

    if (cmd === "edit") {
      const res = editAi2d(file, {
        expectDigest: flags.get("--expect-digest") || null,
        patch: flags.get("--patch") || '{"wear":0.25}',
        regionId: flags.has("--region") ? Number(flags.get("--region")) : 0,
        out: flags.get("-o") || flags.get("--out") || file,
      });
      console.log(
        JSON.stringify(
          {
            ok: true,
            rev: res.rev,
            prev_digest: res.prev_digest,
            digest: res.digest,
            delta_bytes: res.delta_bytes ?? null,
            ed21_record_bytes: res.ed21_record_bytes ?? null,
            ed21_magic: res.ed21_magic ?? null,
            out: res.out,
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "undo") {
      const res = undoAi2d(file, {
        expectDigest: flags.get("--expect-digest") || null,
        out: flags.get("-o") || flags.get("--out") || file,
      });
      console.log(
        JSON.stringify(
          {
            ok: true,
            undone: true,
            rev: res.rev ?? 0,
            digest: res.digest,
            byte_exact: res.byte_exact,
            out: res.out,
          },
          null,
          2
        )
      );
      return 0;
    }

    if (cmd === "export" || cmd === "export-maps") {
      const defaultOut =
        cmd === "export-maps"
          ? path.join(path.dirname(file), path.basename(file, ".ai2d") + ".json")
          : path.join(path.dirname(file), path.basename(file, ".ai2d") + "_maps");
      const outPath = flags.get("-o") || flags.get("--out") || defaultOut;
      const res = exportAi2d(file, {
        out: outPath,
        stripGuard: Boolean(flags.get("--strip-guard")),
        authorizedOwner: Boolean(flags.get("--authorized-owner")),
      });
      console.log(
        JSON.stringify(
          {
            ok: true,
            exported: res.exported,
            files: res.files || null,
            channel_sha256: res.channel_sha256 || null,
            sha256: res.sha256,
          },
          null,
          2
        )
      );
      return 0;
    }

    usage();
    return 1;
  } catch (err) {
    if (err instanceof Ai2dError) {
      console.error(
        JSON.stringify({
          ok: false,
          error: err.code,
          message: err.message,
          ...err.details,
        })
      );
      return err.exitCode || 1;
    }
    console.error(JSON.stringify({ ok: false, error: "ERR_UNEXPECTED", message: String(err?.message || err) }));
    return 1;
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  process.exit(runCli());
}
