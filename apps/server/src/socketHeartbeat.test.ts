import { assert, describe, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import {
  BACKGROUND_DIRECT_SOCKET_HEARTBEAT_INTERVAL,
  BACKGROUND_PROXIED_SOCKET_HEARTBEAT_INTERVAL,
  SOCKET_HEARTBEAT_FRAME,
  SOCKET_HEARTBEAT_INTERVAL,
  withSocketHeartbeat,
} from "./socketHeartbeat.ts";

describe("withSocketHeartbeat", () => {
  it.effect("writes a heartbeat each interval until the writer's scope closes", () =>
    Effect.gen(function* () {
      const written: Array<string | Uint8Array | Socket.CloseEvent> = [];
      const socket = withSocketHeartbeat(
        Socket.make({
          reader: Effect.never,
          writer: Effect.succeed({
            write: (chunk) => Effect.sync(() => void written.push(chunk)),
            writeAll: (chunks) => Effect.sync(() => void written.push(...chunks)),
          }),
        }),
      );
      const scope = yield* Scope.make();
      yield* Scope.provide(socket.writer, scope);

      yield* TestClock.adjust(SOCKET_HEARTBEAT_INTERVAL);
      yield* TestClock.adjust(SOCKET_HEARTBEAT_INTERVAL);
      assert.deepStrictEqual(written, [SOCKET_HEARTBEAT_FRAME, SOCKET_HEARTBEAT_FRAME]);

      yield* Scope.close(scope, Exit.void);
      yield* TestClock.adjust(SOCKET_HEARTBEAT_INTERVAL);
      assert.strictEqual(written.length, 2);
    }),
  );

  it.effect(
    "defers heartbeats while outbound frames are written and resumes cleanly after idle or slow wakeups",
    () =>
      Effect.gen(function* () {
        const baseClock = yield* Clock.Clock;
        let extraSleepDelayMs = 0;
        const throttledClock: Clock.Clock = {
          ...baseClock,
          sleep: (duration) => {
            const millis = Duration.toMillis(duration);
            if (extraSleepDelayMs > 0 && Number.isFinite(millis)) {
              const extra = extraSleepDelayMs;
              extraSleepDelayMs = 0;
              return baseClock.sleep(Duration.millis(millis + extra));
            }
            return baseClock.sleep(duration);
          },
        };
        const written: Array<string | Uint8Array | Socket.CloseEvent> = [];
        const socket = withSocketHeartbeat(
          Socket.make({
            reader: Effect.never,
            writer: Effect.succeed({
              write: (chunk) => Effect.sync(() => void written.push(chunk)),
              writeAll: (chunks) => Effect.sync(() => void written.push(...chunks)),
            }),
          }),
        );
        const scope = yield* Scope.make();
        const writer = yield* Scope.provide(socket.writer, scope).pipe(
          Effect.provideService(Clock.Clock, throttledClock),
        );

        yield* TestClock.adjust("15 seconds");
        yield* writer.write("frame-1");
        yield* TestClock.adjust("15 seconds");
        yield* writer.writeAll(["frame-2", "frame-3"]);
        yield* TestClock.adjust("15 seconds");
        assert.deepStrictEqual(written, ["frame-1", "frame-2", "frame-3"]);

        yield* TestClock.adjust("5 seconds");
        assert.deepStrictEqual(written, ["frame-1", "frame-2", "frame-3", SOCKET_HEARTBEAT_FRAME]);

        // Write at +10s, then delay the next idle sleep by +30s: should emit a single heartbeat on wake, not a burst.
        yield* TestClock.adjust("10 seconds");
        yield* writer.write("frame-4");
        extraSleepDelayMs = 30_000;
        yield* TestClock.adjust("20 seconds");
        assert.deepStrictEqual(written, [
          "frame-1",
          "frame-2",
          "frame-3",
          SOCKET_HEARTBEAT_FRAME,
          "frame-4",
        ]);

        yield* TestClock.adjust("30 seconds");
        assert.deepStrictEqual(written, [
          "frame-1",
          "frame-2",
          "frame-3",
          SOCKET_HEARTBEAT_FRAME,
          "frame-4",
          SOCKET_HEARTBEAT_FRAME,
        ]);

        yield* TestClock.adjust("19 seconds");
        assert.strictEqual(written.length, 6);
        yield* TestClock.adjust("1 second");
        assert.strictEqual(written.length, 7);

        yield* Scope.close(scope, Exit.void);
      }),
  );

  it.effect(
    "relaxes heartbeat cadence while backgrounded and wakes immediately on foreground return",
    () =>
      Effect.gen(function* () {
        const written: Array<string | Uint8Array | Socket.CloseEvent> = [];
        const background = yield* SubscriptionRef.make(false);
        const socket = withSocketHeartbeat(
          Socket.make({
            reader: Effect.never,
            writer: Effect.succeed({
              write: (chunk) => Effect.sync(() => void written.push(chunk)),
              writeAll: (chunks) => Effect.sync(() => void written.push(...chunks)),
            }),
          }),
          {
            background,
            backgroundInterval: BACKGROUND_DIRECT_SOCKET_HEARTBEAT_INTERVAL,
          },
        );
        const scope = yield* Scope.make();
        yield* Scope.provide(socket.writer, scope);

        // Foreground uses the 20s interval.
        yield* TestClock.adjust(SOCKET_HEARTBEAT_INTERVAL);
        assert.strictEqual(written.length, 1);

        // Entering background mid-interval switches to the 180s interval without firing at 20s.
        yield* TestClock.adjust("10 seconds");
        yield* SubscriptionRef.set(background, true);
        yield* TestClock.adjust("10 seconds");
        assert.strictEqual(written.length, 1);

        // Repeated background lease refreshes do not trigger early heartbeats.
        yield* SubscriptionRef.set(background, true);
        yield* TestClock.adjust("159 seconds");
        assert.strictEqual(written.length, 1);
        yield* TestClock.adjust("1 second");
        assert.strictEqual(written.length, 2);

        // Returning to foreground after >20s idle wakes immediately, writes once, and restores 20s cadence.
        yield* TestClock.adjust("35 seconds");
        assert.strictEqual(written.length, 2);
        yield* SubscriptionRef.set(background, false);
        yield* TestClock.adjust(Duration.zero);
        assert.strictEqual(written.length, 3);

        yield* TestClock.adjust("19 seconds");
        assert.strictEqual(written.length, 3);
        yield* TestClock.adjust("1 second");
        assert.strictEqual(written.length, 4);

        // Returning to foreground after <20s idle waits only the remaining foreground interval.
        yield* SubscriptionRef.set(background, true);
        yield* TestClock.adjust("10 seconds");
        yield* SubscriptionRef.set(background, false);
        yield* TestClock.adjust(Duration.zero);
        assert.strictEqual(written.length, 4);
        yield* TestClock.adjust("9 seconds");
        assert.strictEqual(written.length, 4);
        yield* TestClock.adjust("1 second");
        assert.strictEqual(written.length, 5);

        yield* Scope.close(scope, Exit.void);
      }),
  );

  it.effect("defaults background interval to the proxied interval when omitted", () =>
    Effect.gen(function* () {
      const written: Array<string | Uint8Array | Socket.CloseEvent> = [];
      const background = yield* SubscriptionRef.make(true);
      const socket = withSocketHeartbeat(
        Socket.make({
          reader: Effect.never,
          writer: Effect.succeed({
            write: (chunk) => Effect.sync(() => void written.push(chunk)),
            writeAll: (chunks) => Effect.sync(() => void written.push(...chunks)),
          }),
        }),
        { background },
      );
      const scope = yield* Scope.make();
      yield* Scope.provide(socket.writer, scope);

      yield* TestClock.adjust(Duration.seconds(44));
      assert.strictEqual(written.length, 0);
      yield* TestClock.adjust(Duration.seconds(1));
      assert.strictEqual(written.length, 1);
      yield* TestClock.adjust(BACKGROUND_PROXIED_SOCKET_HEARTBEAT_INTERVAL);
      assert.strictEqual(written.length, 2);

      yield* Scope.close(scope, Exit.void);
    }),
  );
});
