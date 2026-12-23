import * as Context from "effect/Context";
import * as Option from "effect/Option";

export const THREAD_SNAPSHOT_IDLE_TTL_MS = 5 * 60_000;
const THREAD_SNAPSHOT_MAX_IDLE_COUNT = 16;
// Turn items carry the payload, so their count stands in for the retained bytes.
const THREAD_SNAPSHOT_MAX_IDLE_ROWS = 20_000;

/** The caps `makeThreadResumeRetention` keeps left threads' snapshots under. */
export const ThreadRetentionLimits = Context.Reference<{
  readonly maxIdle: number;
  readonly maxIdleRows: number;
}>("@t3tools/client-runtime/state/threadRetention/ThreadRetentionLimits", {
  defaultValue: () => ({
    maxIdle: THREAD_SNAPSHOT_MAX_IDLE_COUNT,
    maxIdleRows: THREAD_SNAPSHOT_MAX_IDLE_ROWS,
  }),
});

interface RetainedSnapshot {
  readonly persisted: boolean;
  readonly state: {
    readonly data: Option.Option<{ readonly turnItems: ReadonlyArray<unknown> }>;
  };
}

interface RetainedThread {
  snapshot: RetainedSnapshot | undefined;
}

/**
 * Bounds the snapshots that threads keep warm for their idle TTL. Mounted threads are never
 * touched. Of the unmounted ones, the most recently left survive up to the count and row caps;
 * the newest always stays, however large. A snapshot not yet saved to disk is spared the count
 * cap but not the row cap: a thread too big to save would otherwise outlive every cap.
 */
export function makeThreadResumeRetention(limits: {
  readonly maxIdle: number;
  readonly maxIdleRows: number;
}) {
  const entries = new Map<string, { readonly thread: RetainedThread; active: number }>();

  const evict = () => {
    let idle = 0;
    let rows = 0;
    for (const entry of [...entries.values()].reverse()) {
      const snapshot = entry.thread.snapshot;
      if (entry.active > 0 || snapshot === undefined) continue;
      idle += 1;
      rows += Option.isSome(snapshot.state.data) ? snapshot.state.data.value.turnItems.length : 0;
      if (idle === 1) continue;
      if (rows > limits.maxIdleRows || (snapshot.persisted && idle > limits.maxIdle)) {
        entry.thread.snapshot = undefined;
      }
    }
  };

  return {
    /** Reapplies the caps once a kept snapshot is saved. */
    evict,
    register: (key: string, thread: RetainedThread) => {
      entries.set(key, { thread, active: 0 });
    },
    forget: (key: string, thread: RetainedThread) => {
      if (entries.get(key)?.thread === thread) entries.delete(key);
    },
    activate: (key: string) => {
      const entry = entries.get(key);
      if (entry) entry.active += 1;
    },
    deactivate: (key: string) => {
      const entry = entries.get(key);
      if (!entry) return;
      entry.active = Math.max(0, entry.active - 1);
      entries.delete(key);
      entries.set(key, entry);
      evict();
    },
  };
}
