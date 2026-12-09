import { extractJsonObject } from "@t3tools/shared/schemaJson";
import * as DateTime from "effect/DateTime";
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

export function proxyCooldownResetAt(
  now: DateTime.Utc,
  ...messages: ReadonlyArray<string | null | undefined>
): string | undefined {
  for (const message of messages) {
    if (!message) continue;
    const seconds = Option.getOrUndefined(decodeProxyCooldown(extractJsonObject(message)))?.error
      .reset_seconds;
    if (seconds === undefined || !Number.isSafeInteger(seconds) || seconds <= 0) continue;
    const resetMs = DateTime.toEpochMillis(now) + seconds * 1000;
    if (resetMs < 8.64e15) return DateTime.formatIso(DateTime.makeUnsafe(resetMs));
  }
  return undefined;
}
