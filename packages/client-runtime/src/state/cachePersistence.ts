import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { CachePersistencePolicy } from "../platform/persistence.ts";

/**
 * For caches every environment saves once it is live. At launch those saves all encode at the same
 * time, right when the first screen draws and slower environments still connect. An app closed
 * before then saves at once, or a quick look at it would leave the next launch the old rows.
 */
export const SAVE_AFTER_LAUNCH = "4 seconds";

// Do not debounce upstream: its consumer can retain an older snapshot during a save.
export const runCachePersistence = Effect.fn("runCachePersistence")(function* <A, E, R>(
  queue: Queue.Queue<A>,
  persist: (value: A) => Effect.Effect<void, E, R>,
  interval?: Duration.Input,
  first: { readonly after: Duration.Input; readonly orOnce?: Effect.Effect<void> } = {
    after: "500 millis",
  },
) {
  const policy = yield* CachePersistencePolicy;
  const flushRequests = yield* Queue.sliding<void>(1);
  yield* policy.flushes.pipe(
    Stream.runForEach(() => Queue.offer(flushRequests, undefined)),
    Effect.forkChild,
  );
  let next = yield* Queue.take(queue);
  yield* (first.orOnce ?? Effect.never).pipe(Effect.timeoutOption(first.after));
  next = Option.getOrElse(yield* Queue.poll(queue), () => next);
  while (true) {
    yield* persist(next);
    yield* Queue.take(flushRequests).pipe(
      Effect.timeoutOrElse({ duration: interval ?? policy.interval, orElse: () => Effect.void }),
    );
    next = yield* Queue.take(queue);
  }
});
