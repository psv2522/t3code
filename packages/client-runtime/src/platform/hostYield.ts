import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";

export const ROWS_PER_CHUNK = 32;
export const WORK_SLICE_MS = 2;

// Effect's own yield resumes through `setImmediate` where the host defines it and a
// zero-delay timer otherwise. React Native's `setImmediate` is a microtask shim, so
// nothing from the host runs before the fiber resumes. A timer yields on every host;
// a browser can pass a yield that its timer clamping and throttling do not slow.
export const yieldToHostTimer = Effect.callback<void>((resume) => {
  // oxlint-disable-next-line effecttsgo/global-timers-in-effect -- A host timer, not Effect.sleep, is the point.
  const timer = setTimeout(() => resume(Effect.void), 0);
  return Effect.sync(() => clearTimeout(timer));
});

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
