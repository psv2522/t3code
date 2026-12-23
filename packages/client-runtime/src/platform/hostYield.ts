// oxlint-disable effecttsgo/global-timers -- Host turns, not Effect.sleep, are the point.
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Scheduler from "effect/Scheduler";
import type * as Schema from "effect/Schema";

export const ROWS_PER_CHUNK = 32;
export const WORK_SLICE_MS = 2;

/** React Native's own task queue, the one React renders from. Other hosts do not have it. */
interface NativeRuntimeScheduler {
  readonly unstable_NormalPriority: number;
  readonly unstable_LowPriority: number;
  readonly unstable_scheduleCallback: (priority: number, task: () => void) => unknown;
}

const nativeRuntimeScheduler = () =>
  (globalThis as { nativeRuntimeScheduler?: NativeRuntimeScheduler }).nativeRuntimeScheduler;

// React Native runs due timers before any render that waits, for up to five seconds. A yield
// there takes its turn behind the renders instead, and timers still run before it.
const runInHostTurn = (task: () => void): void => {
  const native = nativeRuntimeScheduler();
  if (native === undefined) setTimeout(task, 0);
  else native.unstable_scheduleCallback(native.unstable_NormalPriority, () => task());
};

/** The longest `runWhenFibersWait` lets fibers go first. */
const MAX_FIBERS_FIRST_MS = 50;

/**
 * Runs `task` once no fiber is ready to run, such as when all of them wait for native reads, or
 * soon after if they stay busy.
 */
export const runWhenFibersWait = (task: () => void): void => {
  const native = nativeRuntimeScheduler();
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    task();
  };
  const timer = setTimeout(run, native === undefined ? 0 : MAX_FIBERS_FIRST_MS);
  native?.unstable_scheduleCallback(native.unstable_LowPriority, run);
};

// Effect's own yield resumes through `setImmediate` where the host defines it and a
// zero-delay timer otherwise. React Native's `setImmediate` is a microtask shim, so
// nothing from the host runs before the fiber resumes. This yields on every host;
// a browser can pass a yield that its timer clamping and throttling do not slow.
export const yieldToHostTimer = Effect.callback<void>((resume) => {
  runInHostTurn(() => resume(Effect.void));
});

/** How long fibers that wake each other keep the thread before the host gets a turn. */
const FIBER_SLICE_MS = 8;
let sliceEndsAt = 0;

/**
 * An `AtomRegistry`'s `scheduleTask` for React Native. Effect's default there is a microtask, so
 * timers, touches and renders wait until every fiber is idle, which takes over a second when
 * many environments connect. Here a slice of microtasks ends in a host turn. A host turn for
 * each task would put every step of a connection behind the renders of its launch.
 */
export const scheduleFiberTask = (task: () => void): (() => void) => {
  let cancelled = false;
  const run = () => {
    if (!cancelled) task();
  };
  if (performance.now() < sliceEndsAt) queueMicrotask(run);
  else {
    runInHostTurn(() => {
      sliceEndsAt = performance.now() + FIBER_SLICE_MS;
      run();
    });
  }
  return () => {
    cancelled = true;
  };
};

/** How long fibers that go first may run before the host gets one turn anyway. */
const FIRST_BUDGET_MS = 100;

/**
 * A scheduler for the fibers of the one thing a person waits for while many others start, such as
 * the thread a launch opens. Each step of a subscription is a task, and `scheduleFiberTask` can put
 * each behind a render. These run at once until `end`, or for `limitMs`, and then as the others do.
 */
export const makeFirstFiberScheduler = (limitMs: number) => {
  let until = performance.now() + limitMs;
  let spent = 0;
  const scheduler: Scheduler.Scheduler = new Scheduler.MixedScheduler("async", (task) => {
    if (performance.now() >= until) return scheduleFiberTask(task);
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      // Checked here, for tasks queued together. Every fiber has its own dispatcher, so the budget
      // stays spent until the host's turn.
      if (spent > FIRST_BUDGET_MS) {
        runInHostTurn(() => {
          spent = 0;
          if (!cancelled) task();
        });
        return;
      }
      const start = performance.now();
      task();
      spent += performance.now() - start;
    });
    return () => {
      cancelled = true;
    };
  });
  return {
    scheduler,
    end: () => {
      until = 0;
    },
  };
};

/** Decodes row lists chunk by chunk; the lists share one time slice, then yield to the host. */
export const makeSlicedRowDecoder = Effect.fnUntraced(function* (yieldToHost: Effect.Effect<void>) {
  let sliceStartedMs = yield* Clock.currentTimeMillis;
  return Effect.fnUntraced(function* <Row>(
    rows: ReadonlyArray<unknown>,
    decodeChunk: (
      chunk: ReadonlyArray<unknown>,
    ) => Effect.Effect<ReadonlyArray<Row>, Schema.SchemaError>,
  ) {
    if (rows.length <= ROWS_PER_CHUNK) return yield* decodeChunk(rows);
    const decoded: Array<Row> = [];
    for (let start = 0; start < rows.length; start += ROWS_PER_CHUNK) {
      if ((yield* Clock.currentTimeMillis) - sliceStartedMs >= WORK_SLICE_MS) {
        yield* yieldToHost;
        sliceStartedMs = yield* Clock.currentTimeMillis;
      }
      for (const row of yield* decodeChunk(rows.slice(start, start + ROWS_PER_CHUNK))) {
        decoded.push(row);
      }
    }
    return decoded;
  });
});
