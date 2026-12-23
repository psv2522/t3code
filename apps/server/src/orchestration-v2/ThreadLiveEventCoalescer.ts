import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  LiveStreamBufferError,
  makeLiveStreamBudget,
  type RetainedLiveItem,
} from "./LiveStreamBudget.ts";

const COALESCE_WINDOW = Duration.millis(50);
const MAX_PENDING_UPDATES = 512;

type ThreadLiveEvent = Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>;
export type ThreadLiveInput = ThreadLiveEvent | { readonly kind: "synchronized" };

const INTERACTIVE_TURN_ITEM_TYPES: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "user_message",
  "user_input_request",
  "approval_request",
  "secret_request",
  "link_request",
  "handoff_request",
  "feedback_request",
  "run_interrupt_request",
]);

const TERMINAL_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);

type LiveEventDisposition =
  | { readonly kind: "replace"; readonly key: string }
  | { readonly kind: "batch" }
  | { readonly kind: "flush" };

const BATCH: LiveEventDisposition = { kind: "batch" };
const FLUSH: LiveEventDisposition = { kind: "flush" };

/**
 * `replace` events carry a whole entity, so a later update of the same entity supersedes a
 * pending one (a tool call's running → completed included). `flush` events are what a user
 * waits on; everything else waits for the window.
 */
function liveEventDisposition(input: ThreadLiveEvent): LiveEventDisposition {
  const { event } = input;
  const prefix = `${event.threadId}\u0000${event.runId ?? ""}\u0000${event.type}`;
  switch (event.type) {
    case "message.updated":
      if (event.payload.role !== "assistant") return FLUSH;
      // A settling message stays a boundary so its final chunk can ship as a text delta.
      return event.payload.streaming
        ? { kind: "replace", key: `${prefix}\u0000${event.payload.id}` }
        : BATCH;
    case "turn-item.updated": {
      const item = event.payload;
      if (INTERACTIVE_TURN_ITEM_TYPES.has(item.type)) return FLUSH;
      if (
        (item.type === "assistant_message" || item.type === "reasoning") &&
        (item.status !== "running" || !item.streaming)
      ) {
        return BATCH;
      }
      return { kind: "replace", key: `${prefix}\u0000${item.type}\u0000${item.id}` };
    }
    case "node.updated":
    case "subagent.updated":
    case "plan.updated":
      return { kind: "replace", key: `${prefix}\u0000${event.payload.id}` };
    case "runtime-request.updated":
    case "thread.created":
    case "thread.deleted":
      return FLUSH;
    case "run.updated":
      return TERMINAL_RUN_STATUSES.has(event.payload.status) ? FLUSH : BATCH;
    default:
      return BATCH;
  }
}

function coalescibleUpdateKey(input: ThreadLiveEvent): string | null {
  const disposition = liveEventDisposition(input);
  return disposition.kind === "replace" ? disposition.key : null;
}

// These events replace whole entities. Keep each survivor at its original
// position/sequence so a resume cursor cannot skip an unrelated earlier update.
export function coalesceLiveUpdatedEvents(
  events: ReadonlyArray<ThreadLiveEvent>,
): ReadonlyArray<ThreadLiveEvent> {
  const latestUpdates = new Map<string, number>();
  const superseded = new Set<number>();
  const pendingKeys = new Map<ThreadLiveEvent["event"]["type"], string>();

  for (const [index, event] of events.entries()) {
    const key = coalescibleUpdateKey(event);
    if (key === null) {
      latestUpdates.clear();
      pendingKeys.clear();
      continue;
    }
    // Both entity families use insertion order; partial timelines also reject
    // unseen items below their watermark. Keep identity switches within each
    // family, while allowing paired message/item updates to coalesce.
    const pendingKey = pendingKeys.get(event.event.type);
    if (pendingKey !== undefined && pendingKey !== key) latestUpdates.clear();
    pendingKeys.set(event.event.type, key);
    const previous = latestUpdates.get(key);
    if (previous !== undefined) superseded.add(previous);
    latestUpdates.set(key, index);
  }
  return superseded.size === 0 ? events : events.filter((_, index) => !superseded.has(index));
}

export const makeThreadLiveEventCoalescer = Effect.fn(
  "ThreadLiveEventCoalescer.makeThreadLiveEventCoalescer",
)(function* <E = never>(options?: {
  readonly maxItems?: number;
  readonly maxSerializedBytes?: number;
}) {
  const coalescerScope = yield* Effect.scope;
  const budget = yield* makeLiveStreamBudget(options);
  const cleanupComplete = yield* Deferred.make<void>();
  const output = yield* Queue.unbounded<
    RetainedLiveItem<ThreadLiveInput>,
    E | LiveStreamBufferError | Cause.Done
  >();
  const mutex = yield* Semaphore.make(1);
  const pendingUpdates = new Set<RetainedLiveItem<ThreadLiveEvent>>();
  const latestUpdates = new Map<string, RetainedLiveItem<ThreadLiveEvent>>();
  const pendingKeys = new Map<ThreadLiveEvent["event"]["type"], string>();
  let windowGeneration = 0;
  let windowFiber: Fiber.Fiber<void, never> | null = null;
  let closed = false;

  // cancelWindow/flushPending/offerAll run per live event or batch; sub-ms spans here would flood the rotating trace.
  const cancelWindow = Effect.fnUntraced(function* () {
    const fiber = windowFiber;
    if (!fiber) {
      return;
    }
    windowFiber = null;
    yield* Fiber.interrupt(fiber);
  });

  const flushPending = Effect.fnUntraced(function* () {
    if (pendingUpdates.size === 0) {
      return;
    }
    const items = Array.from(pendingUpdates);
    pendingUpdates.clear();
    latestUpdates.clear();
    pendingKeys.clear();
    yield* Queue.offerAll(output, items);
  }, Effect.uninterruptible);

  const flushWindow = (generation: number) =>
    Effect.sleep(COALESCE_WINDOW).pipe(
      Effect.andThen(
        mutex.withPermits(1)(
          Effect.suspend(() => (generation === windowGeneration ? flushPending() : Effect.void)),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (generation === windowGeneration) {
            windowFiber = null;
          }
        }),
      ),
    );

  // Keep each source batch together so a synchronization marker cannot pass
  // events already pulled from PubSub but still being coalesced.
  const offerAll = Effect.fnUntraced(function* (inputs: ReadonlyArray<ThreadLiveInput>) {
    yield* mutex.withPermits(1)(
      Effect.forEach(
        inputs,
        (input) =>
          Effect.gen(function* () {
            yield* budget.check;
            const startsWindow = pendingUpdates.size === 0;
            const disposition = input.kind === "event" ? liveEventDisposition(input) : FLUSH;
            const key = disposition.kind === "replace" ? disposition.key : null;
            if (input.kind === "event" && key !== null) {
              const pendingKey = pendingKeys.get(input.event.type);
              if (pendingKey !== undefined && pendingKey !== key) latestUpdates.clear();
              pendingKeys.set(input.event.type, key);
              const previous = latestUpdates.get(key);
              yield* budget.replace(previous ? [previous] : [], [input]).pipe(
                Effect.tap(([item]) =>
                  Effect.sync(() => {
                    if (previous) pendingUpdates.delete(previous);
                    pendingUpdates.add(item!);
                    latestUpdates.set(key, item!);
                  }),
                ),
                Effect.uninterruptible,
              );
              if (startsWindow) {
                const generation = ++windowGeneration;
                windowFiber = yield* Effect.forkIn(flushWindow(generation), coalescerScope);
              }
              if (pendingUpdates.size >= MAX_PENDING_UPDATES) {
                yield* cancelWindow();
                windowGeneration += 1;
                yield* flushPending();
              }
              return;
            }

            if (input.kind === "event" && disposition.kind === "batch") {
              yield* budget.retain(input).pipe(
                Effect.tap((item) => Effect.sync(() => pendingUpdates.add(item))),
                Effect.uninterruptible,
              );
              // A batched event is an insertion-order boundary for later replacements.
              latestUpdates.clear();
              pendingKeys.clear();
              if (startsWindow) {
                const generation = ++windowGeneration;
                windowFiber = yield* Effect.forkIn(flushWindow(generation), coalescerScope);
              }
              if (pendingUpdates.size >= MAX_PENDING_UPDATES) {
                yield* cancelWindow();
                windowGeneration += 1;
                yield* flushPending();
              }
              return;
            }

            if (input.kind === "event") {
              yield* budget.retain(input).pipe(
                Effect.tap((item) => Effect.sync(() => pendingUpdates.add(item))),
                Effect.uninterruptible,
              );
            }
            yield* cancelWindow();
            windowGeneration += 1;
            yield* flushPending();
            if (input.kind === "synchronized") {
              yield* budget.retain({ kind: "synchronized" as const }).pipe(
                Effect.flatMap((marker) => Queue.offer(output, marker)),
                Effect.uninterruptible,
              );
            }
          }),
        { discard: true },
      ),
    );
  });

  const close = (cause?: Cause.Cause<E | LiveStreamBufferError>) =>
    mutex.withPermits(1)(
      Effect.gen(function* () {
        if (closed) {
          return;
        }
        closed = true;
        windowGeneration += 1;
        yield* cancelWindow();
        budget.release(pendingUpdates);
        pendingUpdates.clear();
        latestUpdates.clear();
        pendingKeys.clear();
        budget.release(yield* Queue.clear(output).pipe(Effect.orElseSucceed(() => [])));
        if (cause) {
          yield* Queue.failCause(output, cause);
        }
        yield* Queue.shutdown(output);
        yield* Deferred.succeed(cleanupComplete, undefined);
      }),
    );

  yield* Effect.addFinalizer(() => close());
  yield* budget.failed.pipe(
    Effect.catchTags({ LiveStreamBufferError: (error) => close(Cause.fail(error)) }),
    Effect.forkScoped,
  );

  return {
    offer: (input: ThreadLiveInput) => offerAll([input]),
    close,
    end: mutex.withPermits(1)(
      Effect.gen(function* () {
        yield* cancelWindow();
        windowGeneration += 1;
        yield* flushPending();
        yield* Queue.end(output);
      }),
    ),
    offerAll,
    stream: budget.deliver(Stream.fromQueue(output)),
    failed: budget.failed,
    closed: Deferred.await(cleanupComplete),
    usage: budget.usage,
  } as const;
});

export const coalesceThreadLiveStream = <E, R>(source: Stream.Stream<ThreadLiveEvent, E, R>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const coalescer = yield* makeThreadLiveEventCoalescer<E>();
      yield* source.pipe(
        Stream.runForEachArray(coalescer.offerAll),
        Effect.andThen(coalescer.end),
        Effect.raceFirst(coalescer.failed),
        Effect.exit,
        Effect.flatMap((exit) =>
          Exit.isFailure(exit) ? coalescer.close(exit.cause) : Effect.void,
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      return coalescer.stream;
    }),
  );
