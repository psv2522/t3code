import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

// Reverse proxies close a socket after 60 seconds without upstream bytes
// (nginx proxy_read_timeout, AWS ALB), and a suspended client stops pinging.
export const SOCKET_HEARTBEAT_INTERVAL = Duration.seconds(20);
export const BACKGROUND_PROXIED_SOCKET_HEARTBEAT_INTERVAL = Duration.seconds(45);
export const BACKGROUND_DIRECT_SOCKET_HEARTBEAT_INTERVAL = Duration.seconds(180);

// RPC clients count any decoded frame as liveness and ignore unsolicited pongs.
export const SOCKET_HEARTBEAT_FRAME = '{"_tag":"Pong"}';

const SOCKET_HEARTBEAT_INTERVAL_NANOS = Duration.toNanosUnsafe(SOCKET_HEARTBEAT_INTERVAL);

export interface SocketHeartbeatOptions {
  readonly background?: SubscriptionRef.SubscriptionRef<boolean> | undefined;
  readonly backgroundInterval?: Duration.Input | undefined;
}

/** Server side: writes a heartbeat frame after an idle interval for as long as the writer is open. */
export function withSocketHeartbeat(
  socket: Socket.Socket,
  options?: SocketHeartbeatOptions,
): Socket.Socket {
  const background = options?.background;
  const backgroundIntervalNanos = Duration.toNanosUnsafe(
    Duration.fromInputUnsafe(
      options?.backgroundInterval ?? BACKGROUND_PROXIED_SOCKET_HEARTBEAT_INTERVAL,
    ),
  );
  return Socket.make({
    reader: socket.reader,
    writer: Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const writer = yield* socket.writer;
      let lastWriteNanos = clock.monotonicTimeNanosUnsafe();
      let isBackground = background === undefined ? false : yield* SubscriptionRef.get(background);
      const wake = background === undefined ? undefined : yield* Queue.sliding<void>(1);

      if (background !== undefined && wake !== undefined) {
        yield* SubscriptionRef.changes(background).pipe(
          Stream.runForEach((next) =>
            Effect.sync(() => {
              if (next === isBackground) return;
              isBackground = next;
              Queue.offerUnsafe(wake, undefined);
            }),
          ),
          Effect.forkScoped({ startImmediately: true }),
        );
      }

      const markWrite = () => {
        lastWriteNanos = clock.monotonicTimeNanosUnsafe();
      };

      const heartbeatLoop = Effect.gen(function* () {
        for (;;) {
          const intervalNanos = isBackground
            ? backgroundIntervalNanos
            : SOCKET_HEARTBEAT_INTERVAL_NANOS;
          const remainingNanos =
            intervalNanos - (clock.monotonicTimeNanosUnsafe() - lastWriteNanos);
          if (remainingNanos > 0n) {
            if (wake === undefined) {
              yield* Effect.sleep(Duration.nanos(remainingNanos));
            } else {
              yield* Effect.raceFirst(
                Effect.sleep(Duration.nanos(remainingNanos)),
                Queue.take(wake),
              );
            }
            continue;
          }
          // Stamp before writing so an ignored write failure still sleeps a full interval.
          markWrite();
          yield* writer.write(SOCKET_HEARTBEAT_FRAME).pipe(Effect.ignore);
        }
      });

      yield* Effect.forkScoped(heartbeatLoop);

      return {
        write: (chunk) =>
          Effect.suspend(() => {
            markWrite();
            return writer.write(chunk).pipe(Effect.tap(() => Effect.sync(markWrite)));
          }),
        writeAll: (chunks) =>
          Effect.suspend(() => {
            if (chunks.length > 0) markWrite();
            return writer
              .writeAll(chunks)
              .pipe(Effect.tap(() => (chunks.length > 0 ? Effect.sync(markWrite) : Effect.void)));
          }),
      };
    }),
  });
}
