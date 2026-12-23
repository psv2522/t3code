import {
  ANDROID_BACKGROUND_PAUSE_AFTER_MS,
  type NitroApplicationActiveWakeup,
  resolveNitroApplicationActiveWakeup,
} from "./appStateWakeups.ts";

export type BackgroundWatchWakeup =
  | NitroApplicationActiveWakeup
  | "application-background"
  | "network-changed";

export interface BackgroundWatchNative {
  readonly supported: boolean;
  /** False when Android refuses to start the foreground service, e.g. from the background. */
  readonly start: () => boolean;
  readonly stop: () => void;
  readonly onTick: (listener: () => void) => () => void;
}

export interface BackgroundWatchApp {
  readonly os: "ios" | "android";
  readonly currentState: () => string;
  readonly nativeBackgroundDurationMs: () => number | undefined;
  readonly onChange: (listener: (state: string) => void) => () => void;
  readonly onSettledActive: (listener: () => void) => () => void;
  readonly processStartedAtMs?: number;
}

export interface BackgroundWatch {
  readonly supported: boolean;
  readonly isActive: () => boolean;
  readonly start: (options: { readonly shouldNudge: () => boolean }) => void;
  readonly stop: () => void;
  readonly subscribeWakeups: (emit: (wakeup: BackgroundWatchWakeup) => void) => () => void;
}

export function createBackgroundWatch(
  native: BackgroundWatchNative,
  app: BackgroundWatchApp,
): BackgroundWatch {
  let active = false;
  let watching: ReadonlyArray<() => void> | null = null;
  const stoppedListeners = new Set<() => void>();
  const nudgeListeners = new Set<() => void>();

  const setActive = (next: boolean) => {
    if (active === next) return;
    active = next;
    if (!next) for (const listener of stoppedListeners) listener();
  };

  const ensureService = () => {
    if (watching !== null && !active && native.start()) setActive(true);
  };

  return {
    supported: native.supported,
    isActive: () => active,
    start: ({ shouldNudge }) => {
      if (watching !== null || !native.supported) return;
      watching = [
        app.onSettledActive(ensureService),
        // JS timers do not fire in the background with the screen off, so this native tick is the only clock.
        native.onTick(() => {
          if (app.currentState() === "active" || !shouldNudge()) return;
          for (const listener of nudgeListeners) listener();
        }),
      ];
      ensureService();
    },
    stop: () => {
      if (watching === null) return;
      for (const unsubscribe of watching) unsubscribe();
      watching = null;
      native.stop();
      setActive(false);
    },
    subscribeWakeups: (emit) => {
      let backgroundedAtMs = app.currentState() === "background" ? Date.now() : null;
      // Only while the launch's own activation is still to come.
      let launchedAtMs: number | null =
        app.currentState() === "active" ? null : (app.processStartedAtMs ?? null);
      // Cleared when the watch stops at any point in the background, so a gap reconnects.
      let watchedThroughBackground = false;
      let pauseTimer: ReturnType<typeof setTimeout> | undefined;
      const cancelPause = () => {
        clearTimeout(pauseTimer);
        pauseTimer = undefined;
      };
      const onStopped = () => {
        watchedThroughBackground = false;
      };
      const onNudge = () => emit("network-changed");
      stoppedListeners.add(onStopped);
      nudgeListeners.add(onNudge);
      const removeAppState = app.onChange((state) => {
        if (state === "background") {
          backgroundedAtMs = Date.now();
          watchedThroughBackground = active;
          if (app.os !== "android") return;
          cancelPause();
          pauseTimer = setTimeout(() => {
            pauseTimer = undefined;
            if (app.currentState() === "background" && !active) {
              emit("application-background");
            }
          }, ANDROID_BACKGROUND_PAUSE_AFTER_MS);
          return;
        }
        if (state === "active") {
          cancelPause();
          const wakeup = resolveNitroApplicationActiveWakeup({
            nativeBackgroundDurationMs: app.nativeBackgroundDurationMs(),
            fallbackBackgroundedAtMs: backgroundedAtMs,
            nowMs: Date.now(),
            launchedAtMs,
            os: app.os,
            watchedThroughBackground: watchedThroughBackground && active,
          });
          backgroundedAtMs = null;
          launchedAtMs = null;
          watchedThroughBackground = false;
          if (wakeup !== null) emit(wakeup);
        }
      });
      return () => {
        cancelPause();
        stoppedListeners.delete(onStopped);
        nudgeListeners.delete(onNudge);
        removeAppState();
      };
    },
  };
}
