import type { P2codeUpdateAction, P2codeUpdateResult } from "@t3tools/contracts/p2codeUpdate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createP2codeUpdater,
  p2codeChangelog,
  resolveP2codeCheck,
  type P2codeUpdaterStorage,
} from "./p2codeUpdate.ts";

const result = (overrides: Partial<P2codeUpdateResult>): P2codeUpdateResult => ({
  phase: "idle",
  message: null,
  threadId: null,
  version: null,
  upstreamCommits: 0,
  localChanges: false,
  dirty: false,
  ...overrides,
});

function fakeServer(
  replies: Partial<Record<P2codeUpdateAction, Array<P2codeUpdateResult | Error>>>,
) {
  const calls: P2codeUpdateAction[] = [];
  const call = vi.fn(async (action: P2codeUpdateAction) => {
    calls.push(action);
    const reply = replies[action]?.shift() ?? result({});
    if (reply instanceof Error) throw reply;
    return reply;
  });
  return { call, calls };
}

function memoryStorage(): P2codeUpdaterStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    get: (key) => values.get(key) ?? null,
    set: (key, value) => void values.set(key, value),
    remove: (key) => void values.delete(key),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createP2codeUpdater", () => {
  it("checks, starts after confirmation, follows the update through a restart, and completes", async () => {
    const server = fakeServer({
      check: [result({ upstreamCommits: 2 })],
      start: [result({ phase: "syncing" })],
      status: [
        result({}),
        result({ phase: "building" }),
        result({ phase: "installing" }),
        new Error("socket closed"),
        result({ phase: "done", message: "Updated" }),
      ],
    });
    const completed: P2codeUpdateResult[] = [];
    const updater = createP2codeUpdater({
      call: server.call,
      onComplete: (status) => completed.push(status),
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      const confirm = vi.fn(async () => true);
      const outcome = await updater.check({ confirm });
      expect(outcome).toEqual({ kind: "available", changes: ["2 new upstream commits"] });
      expect(confirm).toHaveBeenCalledWith(["2 new upstream commits"]);
      expect(updater.getSnapshot()).toMatchObject({
        progress: { phase: "building" },
        checked: null,
        checking: false,
      });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(updater.getSnapshot().progress?.phase).toBe("installing");
      await vi.advanceTimersByTimeAsync(2_000);
      expect(updater.getSnapshot().progress?.phase).toBe("installing");
      await vi.advanceTimersByTimeAsync(2_000);
      expect(updater.getSnapshot().progress?.phase).toBe("done");
      expect(completed.map((status) => status.message)).toEqual(["Updated"]);
      expect(server.calls).toEqual([
        "status",
        "check",
        "start",
        "status",
        "status",
        "status",
        "status",
      ]);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(server.calls).toHaveLength(7);
      await vi.advanceTimersByTimeAsync(1);
      expect(server.calls).toHaveLength(8);
    } finally {
      updater.dispose();
    }
  });

  it("does not start when the owner declines", async () => {
    const server = fakeServer({ check: [result({ localChanges: true })] });
    const updater = createP2codeUpdater({ call: server.call });
    try {
      const outcome = await updater.check({ confirm: async () => false });
      expect(outcome.kind).toBe("available");
      expect(server.calls).not.toContain("start");
      expect(updater.getSnapshot().checked?.localChanges).toBe(true);
    } finally {
      updater.dispose();
    }
  });

  it("starts with the extras the owner picked", async () => {
    const server = fakeServer({
      check: [result({ upstreamCommits: 1 })],
      start: [result({ phase: "syncing" })],
    });
    const updater = createP2codeUpdater({ call: server.call });
    try {
      await updater.check({ confirm: async () => ({ android: true }) });
      expect(server.call).toHaveBeenCalledWith("start", { android: true });
    } finally {
      updater.dispose();
    }
  });

  it("attaches to an update that is already running when checked", async () => {
    const server = fakeServer({
      status: [result({}), result({ phase: "conflict", threadId: "thread-1" })],
      check: [result({ phase: "building", upstreamCommits: 3 })],
    });
    const updater = createP2codeUpdater({ call: server.call });
    try {
      await vi.advanceTimersByTimeAsync(0);
      const confirm = vi.fn(async () => true);
      expect(await updater.check({ confirm })).toEqual({ kind: "running" });
      expect(confirm).not.toHaveBeenCalled();
      expect(updater.getSnapshot().progress?.phase).toBe("building");
      await vi.advanceTimersByTimeAsync(0);
      expect(updater.getSnapshot().progress?.threadId).toBe("thread-1");
    } finally {
      updater.dispose();
    }
  });

  it("asks for confirmation when a click joins a background check", async () => {
    const pending = Promise.withResolvers<P2codeUpdateResult>();
    const call = vi.fn(async (action: P2codeUpdateAction) =>
      action === "check" ? pending.promise : result({}),
    );
    const updater = createP2codeUpdater({ call, active: false });
    const confirm = vi.fn(async () => false);
    try {
      const background = updater.check();
      const clicked = updater.check({ confirm });
      pending.resolve(result({ upstreamCommits: 2 }));
      expect(await background).toMatchObject({ kind: "available" });
      expect(await clicked).toMatchObject({ kind: "available" });
      expect(confirm).toHaveBeenCalledTimes(1);
      await updater.check();
      expect(confirm).toHaveBeenCalledTimes(1);
    } finally {
      updater.dispose();
    }
  });

  it("runs one check and one start at a time", async () => {
    const pending = Promise.withResolvers<P2codeUpdateResult>();
    const call = vi.fn(async (action: P2codeUpdateAction) =>
      action === "status" ? result({}) : pending.promise,
    );
    const updater = createP2codeUpdater({ call, active: false });
    try {
      const first = updater.check();
      const second = updater.check();
      expect(updater.getSnapshot().checking).toBe(true);
      pending.resolve(result({ dirty: true }));
      expect(await first).toEqual({ kind: "dirty" });
      expect(await second).toEqual({ kind: "dirty" });
      expect(updater.getSnapshot().checking).toBe(false);
      await Promise.all([updater.start(), updater.start()]);
      expect(call.mock.calls.map(([action]) => action)).toEqual(["check", "start"]);
    } finally {
      updater.dispose();
    }
  });

  it("reports a failure once, even across updaters sharing storage, and again after a rerun", async () => {
    const storage = memoryStorage();
    const failed = result({ phase: "failed", message: "Build failed" });
    const completed: string[] = [];
    const first = createP2codeUpdater({
      call: fakeServer({ status: [failed, failed] }).call,
      storage,
      onComplete: (status) => completed.push(status.message ?? ""),
    });
    await vi.advanceTimersByTimeAsync(30_000);
    first.dispose();
    expect(completed).toEqual(["Build failed"]);

    const second = createP2codeUpdater({
      call: fakeServer({
        status: [failed, result({ phase: "building" }), failed],
      }).call,
      storage,
      onComplete: (status) => completed.push(status.message ?? ""),
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(completed).toEqual(["Build failed"]);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(storage.values.size).toBe(0);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(completed).toEqual(["Build failed", "Build failed"]);
    } finally {
      second.dispose();
    }
  });

  it("pauses while inactive, refreshes on resume, and ignores replies after dispose", async () => {
    const pending = Promise.withResolvers<P2codeUpdateResult>();
    const call = vi.fn(() => pending.promise);
    const listener = vi.fn();
    const updater = createP2codeUpdater({ call, active: false });
    updater.subscribe(listener);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(call).not.toHaveBeenCalled();
    updater.setActive(true);
    expect(call).toHaveBeenCalledTimes(1);
    updater.dispose();
    pending.resolve(result({ phase: "building" }));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(listener).not.toHaveBeenCalled();
    expect(updater.getSnapshot().progress).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("checks on the first poll and then every half hour", async () => {
    const server = fakeServer({
      check: [result({ upstreamCommits: 2 }), result({ upstreamCommits: 3 })],
    });
    const updater = createP2codeUpdater({ call: server.call, autoCheck: true });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(server.calls).toEqual(["status", "check"]);
      expect(updater.getSnapshot().checked?.upstreamCommits).toBe(2);
      await vi.advanceTimersByTimeAsync(29 * 60_000);
      expect(server.calls.filter((call) => call === "check")).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(90_000);
      expect(server.calls.filter((call) => call === "check")).toHaveLength(2);
      expect(updater.getSnapshot().checked?.upstreamCommits).toBe(3);
    } finally {
      updater.dispose();
    }
  });

  it("does not check on its own during an update", async () => {
    const call = vi.fn(async (action: P2codeUpdateAction) =>
      result(action === "status" ? { phase: "building" } : { upstreamCommits: 1 }),
    );
    const updater = createP2codeUpdater({ call, autoCheck: true });
    try {
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(call).not.toHaveBeenCalledWith("check");
    } finally {
      updater.dispose();
    }
  });

  it("does not check on its own unless asked to", async () => {
    const server = fakeServer({});
    const updater = createP2codeUpdater({ call: server.call });
    try {
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(server.calls).not.toContain("check");
    } finally {
      updater.dispose();
    }
  });

  it("keeps a late status reply from overwriting a newly started update", async () => {
    const pending = Promise.withResolvers<P2codeUpdateResult>();
    const call = vi
      .fn<(action: P2codeUpdateAction) => Promise<P2codeUpdateResult>>()
      .mockImplementationOnce(() => pending.promise)
      .mockImplementation(async () => result({ phase: "building" }));
    const updater = createP2codeUpdater({ call });
    try {
      await updater.start();
      pending.resolve(result({}));
      await vi.advanceTimersByTimeAsync(1);
      expect(updater.getSnapshot().progress?.phase).toBe("building");
      expect(call).toHaveBeenCalledTimes(3);
    } finally {
      updater.dispose();
    }
  });
});

describe("resolveP2codeCheck", () => {
  it("reports up to date when nothing is pending", () => {
    expect(resolveP2codeCheck(result({}))).toEqual({ kind: "up-to-date" });
  });

  it("lists upstream and local changes", () => {
    expect(resolveP2codeCheck(result({ upstreamCommits: 4, localChanges: true }))).toEqual({
      kind: "available",
      changes: ["4 new upstream commits", "p2code changes made since the last install"],
    });
    expect(resolveP2codeCheck(result({ upstreamCommits: 1 }))).toEqual({
      kind: "available",
      changes: ["1 new upstream commit"],
    });
  });

  it("refuses to start over uncommitted changes", () => {
    expect(resolveP2codeCheck(result({ upstreamCommits: 2, dirty: true }))).toEqual({
      kind: "dirty",
    });
  });

  it("attaches to an update that is already running", () => {
    for (const phase of ["building", "conflict"] as const) {
      expect(resolveP2codeCheck(result({ phase, upstreamCommits: 2 }))).toEqual({
        kind: "running",
      });
    }
  });
});

describe("p2codeChangelog", () => {
  it("lists upstream and local changes for the hover card, ignoring dirty trees and running updates", () => {
    expect(
      p2codeChangelog(
        result({
          upstreamCommits: 19,
          upstreamSubjects: ["fix(web): spike (#59083)", "perf(server): skip detection"],
          localChanges: true,
          dirty: true,
        }),
      ),
    ).toEqual([
      {
        title: "19 new upstream commits",
        items: ["fix(web): spike", "perf(server): skip detection"],
        omitted: 17,
      },
      { title: "p2code changes made since the last install", items: [], omitted: 0 },
    ]);
    expect(p2codeChangelog(result({}))).toEqual([]);
    expect(p2codeChangelog(result({ phase: "building", upstreamCommits: 2 }))).toEqual([]);
  });
});
