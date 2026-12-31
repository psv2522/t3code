import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpRouter from "effect/http/HttpRouter";
import { expect } from "vite-plus/test";

import * as P2codeReleasesHttp from "./P2codeReleasesHttp.ts";

const VERSION = "0.1.19-nightly.99261231.33021";

const withReleaseServer = <A, E>(
  run: (
    handler: (request: Request) => Promise<Response>,
    dirs: { readonly home: string; readonly releaseDir: string },
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  options?: { readonly setUp?: boolean; readonly platform?: NodeJS.Platform },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const releaseDir = path.join(home, "builds", VERSION, "release", `v${VERSION}`);
    yield* fs.makeDirectory(releaseDir, { recursive: true });
    if (options?.setUp !== false) {
      const repo = path.join(home, "checkout");
      yield* fs.makeDirectory(path.join(repo, "scripts"), { recursive: true });
      yield* fs.writeFileString(path.join(repo, "scripts", "p2code-update.sh"), "");
      yield* fs.writeFileString(path.join(home, "repo"), `${repo}\n`);
    }
    const layer = Layer.mergeAll(
      P2codeReleasesHttp.layer,
      NodeServices.layer,
      Layer.succeed(HostProcess.Platform, options?.platform ?? "darwin"),
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: { P2CODE_OUT: home } })),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(layer, { disableLogger: true });
    try {
      return yield* run(handler, { home, releaseDir });
    } finally {
      yield* Effect.promise(() => dispose());
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("serves SHA256SUMS and CLI archives for a staged p2code build", () =>
  withReleaseServer((handler, { releaseDir }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const archiveName = `t3-${VERSION}-linux-x64.tar.gz`;
      const checksums = `${"a".repeat(64)}  ${archiveName}\n`;
      const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      yield* fs.writeFileString(path.join(releaseDir, "SHA256SUMS"), checksums);
      yield* fs.writeFile(path.join(releaseDir, archiveName), payload);

      const sumRes = yield* Effect.promise(() =>
        handler(new Request(`http://localhost/api/p2code/releases/v${VERSION}/SHA256SUMS`)),
      );
      expect(sumRes.status).toBe(200);
      expect(sumRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(yield* Effect.promise(() => sumRes.text())).toBe(checksums);

      const headRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/p2code/releases/v${VERSION}/${archiveName}`, {
            method: "HEAD",
          }),
        ),
      );
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-length")).toBe(String(payload.byteLength));
      expect(headRes.headers.get("accept-ranges")).toBe("bytes");

      const rangeRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/p2code/releases/v${VERSION}/${archiveName}`, {
            headers: { range: "bytes=4-" },
          }),
        ),
      );
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get("content-range")).toBe("bytes 4-9/10");
      expect(rangeRes.headers.get("content-length")).toBe("6");
      expect(new Uint8Array(yield* Effect.promise(() => rangeRes.arrayBuffer()))).toEqual(
        payload.slice(4),
      );

      const badRangeRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/p2code/releases/v${VERSION}/${archiveName}`, {
            headers: { range: "bytes=99-" },
          }),
        ),
      );
      expect(badRangeRes.status).toBe(416);
      expect(badRangeRes.headers.get("content-range")).toBe("bytes */10");
    }),
  ),
);

it.effect("rejects non-p2code versions, unexpected files, traversal, and non-p2code hosts", () =>
  withReleaseServer((handler, { releaseDir }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(path.join(releaseDir, "SHA256SUMS"), "ok\n");
      yield* fs.writeFileString(path.join(releaseDir, "secret.txt"), "nope\n");

      const badRequests = [
        `http://localhost/api/p2code/releases/v0.1.19-nightly.20261231.7058/SHA256SUMS`,
        `http://localhost/api/p2code/releases/v${VERSION}/secret.txt`,
        `http://localhost/api/p2code/releases/v${VERSION}/..%2F..%2Frepo`,
        `http://localhost/api/p2code/releases/v${VERSION}/t3-0.1.19-nightly.99261231.99999-linux-x64.tar.gz`,
      ];
      for (const url of badRequests) {
        const res = yield* Effect.promise(() => handler(new Request(url)));
        expect(res.status).toBe(404);
      }
    }),
  ),
);

it.effect("returns 404 when p2code is not configured on the host", () =>
  withReleaseServer(
    (handler, { releaseDir }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.writeFileString(path.join(releaseDir, "SHA256SUMS"), "ok\n");
        const res = yield* Effect.promise(() =>
          handler(new Request(`http://localhost/api/p2code/releases/v${VERSION}/SHA256SUMS`)),
        );
        expect(res.status).toBe(404);
      }),
    { setUp: false },
  ),
);
