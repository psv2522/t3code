import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { resolveUsageLimitReset } from "./usageLimitReset.ts";

const receivedAt = DateTime.makeUnsafe("2030-01-01T00:00:00.000Z");
const after = (seconds: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(DateTime.toEpochMillis(receivedAt) + seconds * 1000));
const cooldown = (seconds: unknown, code = "model_cooldown") =>
  JSON.stringify({
    error: { code, message: "All credentials are cooling down", reset_seconds: seconds },
  });
const POOL_MESSAGE =
  "API Error: Request rejected (429) · All credentials for model claude-opus-5-5 are cooling down";

describe("resolveUsageLimitReset", () => {
  it.effect.each([
    { name: "a bare body", message: cooldown(120), expected: after(120) },
    {
      name: "a body wrapped in retry text",
      message: `exceeded retry limit, last status: 429 Too Many Requests: ${cooldown(60)}`,
      expected: after(60),
    },
    { name: "a zero reset", message: cooldown(0), expected: null },
    { name: "a negative reset", message: cooldown(-1), expected: null },
    { name: "a fractional reset", message: cooldown(1.5), expected: null },
    { name: "a string reset", message: cooldown("60"), expected: null },
    { name: "an overflowing reset", message: cooldown(Number.MAX_SAFE_INTEGER), expected: null },
    { name: "another error code", message: cooldown(90, "other_error"), expected: null },
    { name: "malformed JSON", message: '{"error":{"code":"model_cooldown",', expected: null },
    { name: "plain text", message: "exceeded retry limit", expected: null },
  ])("reads $name", ({ message, expected }) =>
    Effect.gen(function* () {
      assert.equal(yield* resolveUsageLimitReset({ messages: [message], receivedAt }), expected);
    }),
  );

  it.effect("takes the first message that names a reset and skips empty ones", () =>
    Effect.gen(function* () {
      assert.equal(
        yield* resolveUsageLimitReset({
          messages: [undefined, null, "", "plain", cooldown(90), cooldown(30)],
          receivedAt,
        }),
        after(90),
      );
    }),
  );

  it.effect("counts from the clock when no receipt time is given", () =>
    Effect.gen(function* () {
      yield* TestClock.adjust("10 seconds");
      assert.equal(
        yield* resolveUsageLimitReset({ messages: [cooldown(5)] }),
        DateTime.formatIso(DateTime.makeUnsafe(15_000)),
      );
    }),
  );

  it.effect("asks the pool only when a message says its credentials are cooling down", () =>
    Effect.gen(function* () {
      let lookups = 0;
      const pool = Effect.sync(() => {
        lookups += 1;
        return "2030-01-01T01:00:00.000Z";
      });
      assert.equal(
        yield* resolveUsageLimitReset({ messages: [POOL_MESSAGE], receivedAt, pool }),
        "2030-01-01T01:00:00.000Z",
      );
      assert.equal(
        yield* resolveUsageLimitReset({
          messages: [`${POOL_MESSAGE} ${cooldown(30)}`],
          receivedAt,
          pool,
        }),
        after(30),
      );
      assert.equal(
        yield* resolveUsageLimitReset({ messages: ["rate limited"], receivedAt, pool }),
        null,
      );
      assert.equal(lookups, 1);
    }),
  );

  it.effect("falls back after the messages and the pool give nothing", () =>
    Effect.gen(function* () {
      const fallback = "2030-01-02T00:00:00.000Z";
      assert.equal(yield* resolveUsageLimitReset({ messages: [], receivedAt, fallback }), fallback);
      assert.equal(
        yield* resolveUsageLimitReset({
          messages: [POOL_MESSAGE],
          receivedAt,
          pool: Effect.succeed(null),
          fallback,
        }),
        fallback,
      );
      assert.equal(
        yield* resolveUsageLimitReset({ messages: [cooldown(30)], receivedAt, fallback }),
        after(30),
      );
    }),
  );
});
