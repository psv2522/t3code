import { extractJsonObject } from "@t3tools/shared/schemaJson";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeProxyCooldown = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({
        code: Schema.Literal("model_cooldown"),
        reset_seconds: Schema.Number,
      }),
    }),
  ),
);

const POOL_COOLDOWN = /All credentials for model [^\r\n]+ are cooling down/i;

function proxyCooldownResetAt(
  receivedAt: DateTime.Utc,
  messages: ReadonlyArray<string | null | undefined>,
): string | null {
  for (const message of messages) {
    if (!message) continue;
    const seconds = Option.getOrUndefined(decodeProxyCooldown(extractJsonObject(message)))?.error
      .reset_seconds;
    if (seconds === undefined || !Number.isSafeInteger(seconds) || seconds <= 0) continue;
    const resetMs = DateTime.toEpochMillis(receivedAt) + seconds * 1000;
    if (resetMs < 8.64e15) return DateTime.formatIso(DateTime.makeUnsafe(resetMs));
  }
  return null;
}

/**
 * When a usage limit lifts, from what the provider reported, in this order: a proxy's
 * `model_cooldown` body in any message, the credential pool behind a proxy that only said its
 * credentials are cooling down, then `fallback`.
 */
export const resolveUsageLimitReset = Effect.fn("resolveUsageLimitReset")(function* (input: {
  readonly messages: ReadonlyArray<string | null | undefined>;
  readonly receivedAt?: DateTime.Utc;
  readonly pool?: Effect.Effect<string | null>;
  readonly fallback?: string | null;
}) {
  const fromMessages = proxyCooldownResetAt(
    input.receivedAt ?? (yield* DateTime.now),
    input.messages,
  );
  if (fromMessages !== null) return fromMessages;
  const fromPool =
    input.pool !== undefined &&
    input.messages.some((message) => message && POOL_COOLDOWN.test(message))
      ? yield* input.pool
      : null;
  return fromPool ?? input.fallback ?? null;
});
