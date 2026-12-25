import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-branch-base-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("reads a branch's configured base", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const cwd = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const git = (...args: ReadonlyArray<string>) =>
      driver.execute({ operation: "branchBaseConfig.test.git", cwd, args, timeoutMs: 10_000 });
    const baseRef = driver
      .statusDetailsLocal(cwd, { includeBranchChanges: true })
      .pipe(Effect.map((status) => status.branchChanges?.baseRef));

    yield* git("init", "--initial-branch=main");
    yield* git("config", "user.name", "Test");
    yield* git("config", "user.email", "test@example.com");
    yield* git("commit", "--allow-empty", "-m", "initial");
    yield* git("branch", "release/v1");
    yield* git("branch", "release/v2");
    yield* git("checkout", "-b", "feature/a.b");
    yield* git("commit", "--allow-empty", "-m", "feature");

    yield* git("config", "branch.feature/a-b.gh-merge-base", "release/v1");
    assert.strictEqual(yield* baseRef, "main");
    yield* git("config", "--add", "branch.feature/a.b.gh-merge-base", "release/v1");
    assert.strictEqual(yield* baseRef, "release/v1");
    yield* git("config", "--add", "branch.feature/a.b.gh-merge-base", "release/v2");
    assert.strictEqual(yield* baseRef, "release/v2");
    yield* git("config", "branch.feature/a.b.t3-merge-base", "release/v1");
    assert.strictEqual(yield* baseRef, "release/v1");
  }).pipe(Effect.provide(layerTest), Effect.scoped),
);
