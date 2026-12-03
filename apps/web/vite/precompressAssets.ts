// @effect-diagnostics nodeBuiltinImport:off - Build-time compression runs in the Vite process, outside Effect.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import type { Plugin } from "vite-plus";

const MIN_BYTES = 1024;
const COMPRESSIBLE = /\.(?:js|mjs|css|json|svg|wasm|txt|xml|ttf|otf)$/i;

function listFiles(directory: string): string[] {
  return NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".")) return [];
    const full = NodePath.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(full) : [full];
  });
}

/** Writes a `.br` (quality 6) and `.gz` (level 6) beside each compressible file, when smaller. */
export function precompressAssets(outDir: string): string[] {
  const written: string[] = [];
  for (const file of listFiles(outDir)) {
    if (!COMPRESSIBLE.test(file)) continue;
    const source = NodeFS.readFileSync(file);
    if (source.byteLength < MIN_BYTES) continue;
    const variants = [
      [
        ".br",
        NodeZlib.brotliCompressSync(source, {
          params: {
            [NodeZlib.constants.BROTLI_PARAM_QUALITY]: 6,
            [NodeZlib.constants.BROTLI_PARAM_SIZE_HINT]: source.byteLength,
          },
        }),
      ],
      [".gz", NodeZlib.gzipSync(source, { level: 6 })],
    ] as const;
    for (const [extension, compressed] of variants) {
      if (compressed.byteLength >= source.byteLength) continue;
      NodeFS.writeFileSync(`${file}${extension}`, compressed);
      written.push(`${file}${extension}`);
    }
  }
  return written;
}

/** Lets the server stream compressed siblings instead of compressing every request. */
export function precompressAssetsPlugin(options: { readonly enabled: boolean }): Plugin {
  let outDir = "";
  return {
    name: "t3code:precompress-assets",
    apply: "build",
    configResolved(config) {
      outDir =
        options.enabled && !config.isWorker && !config.build.watch
          ? NodePath.resolve(config.root, config.build.outDir)
          : "";
    },
    closeBundle: {
      order: "post",
      handler() {
        if (outDir === "" || !NodeFS.existsSync(outDir)) return;
        precompressAssets(outDir);
      },
    },
  };
}
