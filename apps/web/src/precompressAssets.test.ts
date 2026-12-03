// @effect-diagnostics nodeBuiltinImport:off - Writes real asset files into a temporary build folder.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { describe, expect, it } from "vite-plus/test";

import { precompressAssets } from "../vite/precompressAssets";

describe("precompressAssets", () => {
  it("writes round-tripping br and gz siblings only for compressible files over 1 KiB", () => {
    const outDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "precompress-assets-"));
    try {
      const assets = NodePath.join(outDir, "assets");
      NodeFS.mkdirSync(assets);
      NodeFS.mkdirSync(NodePath.join(outDir, ".vite"));
      const body = "export const value = 1;\n".repeat(200);
      NodeFS.writeFileSync(NodePath.join(assets, "index-AAAAAAAA.js"), body);
      NodeFS.writeFileSync(NodePath.join(assets, "tiny-BBBBBBBB.js"), "x");
      NodeFS.writeFileSync(NodePath.join(assets, "font-CCCCCCCC.woff2"), body);
      NodeFS.writeFileSync(NodePath.join(outDir, "index.html"), body);
      NodeFS.writeFileSync(NodePath.join(outDir, ".vite", "manifest.json"), body);

      const written = precompressAssets(outDir).map((file) => NodePath.relative(outDir, file));

      expect(written.toSorted()).toEqual([
        "assets/index-AAAAAAAA.js.br",
        "assets/index-AAAAAAAA.js.gz",
      ]);
      expect(
        NodeZlib.brotliDecompressSync(
          NodeFS.readFileSync(NodePath.join(assets, "index-AAAAAAAA.js.br")),
        ).toString(),
      ).toBe(body);
      expect(
        NodeZlib.gunzipSync(
          NodeFS.readFileSync(NodePath.join(assets, "index-AAAAAAAA.js.gz")),
        ).toString(),
      ).toBe(body);
    } finally {
      NodeFS.rmSync(outDir, { recursive: true, force: true });
    }
  });
});
