import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { AppState } from "react-native";

// Paused at once: with the screen off, Android JS timers stall, so a grace timer may never fire.
export const clientForegroundChanges = Stream.callback<boolean>((queue) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      Queue.offerUnsafe(queue, AppState.currentState !== "background");
      return AppState.addEventListener("change", (state) => {
        Queue.offerUnsafe(queue, state !== "background");
      });
    }),
    (subscription) => Effect.sync(() => subscription.remove()),
  ).pipe(Effect.asVoid),
);
