// SPDX-License-Identifier: MIT
export const PACKAGE_VERSION = "0.4.0-preview.1";
export const SUPPORTED_VERSIONS = Object.freeze(["0.3", "0.4.0-preview"]);
export function detectAi2dFormat(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const magic = String.fromCharCode(...u8.slice(0, 4));
  if (magic === "AI2D") return { format: "ai2d-v0.4.0-preview", channels: 5 };
  if (magic === "PK\x03\x04") return { format: "ai2d-v0.3", iana: "#1500354" };
  return { format: "unknown" };
}
