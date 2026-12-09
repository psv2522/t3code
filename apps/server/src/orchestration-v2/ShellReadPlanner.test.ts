import {
  type ApplicationStoredEvent,
  type OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeShellReadPlanner } from "./ShellReadPlanner.ts";

const A = ThreadId.make("thread-a");
const B = ThreadId.make("thread-b");

const threadEvent = (sequence: number, threadId: ThreadId, type: string, payload: object = {}) =>
  ({ sequence, commandId: null, event: { threadId, type, payload } }) as ApplicationStoredEvent;
const token = (sequence: number, id = "m1", threadId = A) =>
  threadEvent(sequence, threadId, "message.updated", { id, role: "assistant", streaming: true });
const reasoning = (sequence: number, id = "r1", threadId = A) =>
  threadEvent(sequence, threadId, "turn-item.updated", { id, type: "reasoning", streaming: true });
const tool = (sequence: number, threadId = A) =>
  threadEvent(sequence, threadId, "turn-item.updated", {
    id: `c${sequence}`,
    type: "command_execution",
  });
const runUpdate = (sequence: number, threadId = A) =>
  threadEvent(sequence, threadId, "run.updated");
const projectEvent = (sequence: number) =>
  ({
    sequence,
    aggregateKind: "project",
    aggregateId: "project-a",
    type: "project.meta-updated",
  }) as ApplicationStoredEvent;

const shellOf = (threadId: ThreadId, fields: object = {}) =>
  ({
    id: threadId,
    archivedAt: null,
    blockedOnThreadWait: false,
    ...fields,
  }) as unknown as OrchestrationV2ThreadShell;

/** Plans a batch of live events, then reads and settles every shell the plan could not answer. */
function harness(owner: object = {}) {
  const planner = makeShellReadPlanner(owner);
  const stored = new Map<ThreadId, OrchestrationV2ThreadShell>();
  const readStored = (threadId: ThreadId) => {
    const shell = stored.get(threadId) ?? shellOf(threadId);
    stored.set(threadId, shell);
    return shell;
  };
  return {
    planner,
    run(
      events: ReadonlyArray<ApplicationStoredEvent>,
      now: number,
      read: (threadId: ThreadId) => OrchestrationV2ThreadShell | null = readStored,
    ) {
      const plan = planner.plan(events.map(planner.project), now);
      const shells = new Map<ThreadId, OrchestrationV2ThreadShell | null>();
      for (const stored of plan.events) {
        if ("aggregateKind" in stored) continue;
        const { threadId } = stored.event;
        const held = plan.answered(threadId);
        if (held !== undefined) {
          shells.set(threadId, held);
          continue;
        }
        const shell = read(threadId);
        plan.settle(stored, shell);
        shells.set(threadId, shell);
      }
      return { ...plan, shells };
    },
  };
}

describe("makeShellReadPlanner", () => {
  it("coalesces a live tool burst into one read per thread and keeps project events", () => {
    const { run } = harness();
    const shell = shellOf(A);
    const result = run(
      [tool(1), tool(2), projectEvent(3), tool(4), runUpdate(5, B), tool(6)],
      0,
      (threadId) => (threadId === A ? shell : shellOf(B)),
    );
    expect(result.events.map((stored) => stored.sequence)).toEqual([3, 5, 6]);
    expect(result.unread).toEqual([B, A]);
    expect(result.shells.get(A)).toBe(shell);
  });

  it("keeps a command acknowledgement through a coalesced burst", () => {
    const { planner } = harness();
    const plan = planner.plan(
      [threadEvent(1, A, "thread.pinned"), tool(2)].map(planner.project),
      0,
    );
    expect(plan.events).toHaveLength(1);
    expect(plan.events[0]).toMatchObject({ sequence: 2, acknowledgesCommand: true });
  });

  it("skips shell rereads for tokens on a stream the held shell already counted", () => {
    const { run } = harness();
    expect(run([token(1)], 0).unread).toEqual([A]);
    const shell = run([token(2), reasoning(3), token(4)], 60_000).shells.get(A);
    const counted = run([token(5), reasoning(6)], 60_000);
    expect(counted.unread).toEqual([]);
    expect(counted.shells.get(A)).toBe(shell);

    expect(run([token(7, "m2")], 60_000).unread).toEqual([A]);
  });

  it("reads the shell when any coalesced event is not a token or counter update", () => {
    const { run } = harness();
    run([token(1)], 0);
    expect(run([token(2), runUpdate(3)], 0).unread).toEqual([A]);
    expect(run([runUpdate(5), token(6)], 0).unread).toEqual([A]);
  });

  it("ignores user and settled messages as token streams", () => {
    const { run } = harness();
    const userToken = threadEvent(1, A, "message.updated", {
      id: "u1",
      role: "user",
      streaming: true,
    });
    run([userToken], 0);
    expect(run([{ ...userToken, sequence: 2 } as ApplicationStoredEvent], 0).unread).toEqual([A]);
    run([token(3)], 0);
    const finished = threadEvent(4, A, "message.updated", {
      id: "m1",
      role: "assistant",
      streaming: false,
    });
    expect(run([finished], 0).unread).toEqual([A]);
  });

  it("throttles counter-only tool updates to the refresh window", () => {
    const { run } = harness();
    const shell = shellOf(A);
    expect(run([tool(1)], 0, () => shell).unread).toEqual([A]);
    expect(run([tool(2)], 1_000).shells.get(A)).toBe(shell);
    expect(run([tool(3)], 2_999).unread).toEqual([]);
    const reread = () => shellOf(A);
    expect(run([tool(4)], 3_000, reread).unread).toEqual([A]);
    expect(run([tool(5), token(6)], 3_500, reread).unread).toEqual([A]);
    expect(run([token(7), tool(8)], 4_000).unread).toEqual([]);
    expect(run([tool(9)], 6_500, reread).unread).toEqual([A]);
  });

  it("does not throttle counters while the thread waits on another", () => {
    const { run } = harness();
    run([tool(1)], 0, () => shellOf(A, { blockedOnThreadWait: true }));
    expect(run([tool(2)], 1_500).unread).toEqual([A]);
  });

  it("forgets an archived or removed thread's shell", () => {
    const { run } = harness();
    run([token(1)], 0);
    run([runUpdate(2)], 0, () => shellOf(A, { archivedAt: "2026-01-01T00:00:00.000Z" }));
    expect(run([token(3)], 5_000).unread).toEqual([A]);
    run([runUpdate(4)], 5_000, () => null);
    expect(run([token(5)], 10_000).unread).toEqual([A]);
  });

  describe("shared reads", () => {
    it("answers a subscriber of the same owner from a fresh read at or after its sequence", () => {
      const owner = {};
      const shell = shellOf(A);
      harness(owner).run([runUpdate(10)], 1_000, () => shell);

      const other = harness(owner);
      const shared = other.run([runUpdate(10)], 1_500);
      expect(shared.unread).toEqual([]);
      expect(shared.shells.get(A)).toBe(shell);
      expect(other.run([runUpdate(9)], 1_500).unread).toEqual([]);
      const later = makeShellReadPlanner(owner);
      expect(later.plan([runUpdate(11)].map(later.project), 1_500).unread).toEqual([A]);
      expect(later.plan([runUpdate(10)].map(later.project), 2_000).unread).toEqual([A]);
      expect(harness({}).run([runUpdate(10)], 1_500).unread).toEqual([A]);
    });

    it("shares a removed thread as removed", () => {
      const owner = {};
      harness(owner).run([runUpdate(1)], 0, () => null);
      const shared = harness(owner).run([runUpdate(1)], 0);
      expect(shared.unread).toEqual([]);
      expect(shared.shells.get(A)).toBeNull();
    });

    it("keeps the newer read when an older one settles late", () => {
      const owner = {};
      const planner = makeShellReadPlanner(owner);
      const slow = planner.plan([runUpdate(10)].map(planner.project), 1_000);
      const newer = shellOf(A, { title: "newer" });
      harness(owner).run([runUpdate(12)], 1_000, () => newer);
      const [stored] = slow.events;
      if (stored === undefined || "aggregateKind" in stored) throw new Error("expected a thread");
      slow.settle(stored, shellOf(A, { title: "older" }));
      expect(
        harness(owner)
          .run([runUpdate(12)], 1_200)
          .shells.get(A),
      ).toBe(newer);
    });

    it("lets a shared read count tokens for the subscriber that used it", () => {
      const owner = {};
      const shell = shellOf(A);
      harness(owner).run([token(1)], 0, () => shell);
      const other = harness(owner);
      expect(other.run([token(1)], 0).unread).toEqual([]);
      const later = other.run([token(2)], 60_000);
      expect(later.unread).toEqual([]);
      expect(later.shells.get(A)).toBe(shell);
    });
  });

  describe("bounds", () => {
    const threads = Array.from({ length: 129 }, (_, index) => ThreadId.make(`thread-${index}`));

    it("holds at most 128 thread shells, evicting the least recently read", () => {
      const { run } = harness();
      run(
        threads.map((threadId, index) => token(index + 1, `m-${index}`, threadId)),
        0,
      );
      const next = threads.map((threadId, index) => token(200 + index, `m-${index}`, threadId));
      expect(run([next[0]!], 60_000).unread).toEqual([threads[0]]);
      expect(run([next[128]!], 60_000).unread).toEqual([]);
    });

    it("tracks at most 512 token streams", () => {
      const { run } = harness();
      run(
        Array.from({ length: 513 }, (_, index) => reasoning(index + 1, `r-${index}`)),
        0,
      );
      expect(run([reasoning(600, "r-512")], 60_000).unread).toEqual([]);
      expect(run([reasoning(601, "r-0")], 60_000).unread).toEqual([A]);
    });

    it("shares at most 128 thread reads per owner", () => {
      const owner = {};
      harness(owner).run(
        threads.map((threadId, index) => runUpdate(index + 1, threadId)),
        0,
      );
      expect(harness(owner).run([runUpdate(1, threads[0]!)], 0).unread).toEqual([threads[0]]);
      expect(harness(owner).run([runUpdate(129, threads[128]!)], 0).unread).toEqual([]);
    });
  });
});
