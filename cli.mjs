#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Backward-compatible CLI entrypoint for @refmuse/ai2d@0.4.0-preview.2

import { runCli } from "./bin/ai2d.mjs";

process.exit(runCli(process.argv.slice(2)));
