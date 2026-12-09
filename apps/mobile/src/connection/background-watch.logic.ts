import type { AppStateStatus, PlatformOSType } from "react-native";

import {
  ANDROID_BACKGROUND_PAUSE_AFTER_MS,
  mobileApplicationActiveWakeup,
  type MobileApplicationActiveWakeup,
} from "./app-state-wakeups";

export type BackgroundWatchWakeup =
  | MobileApplicationActiveWakeup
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
  readonly os: PlatformOSType;
  readonly currentState: () => string | null | undefined;
  readonly onChange: (listener: (state: AppStateStatus) => void) => () => void;
  readonly onSettledActive: (listener: () => void) => () => void;
  readonly isHandoffActive: () => boolean;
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
          if (app.isHandoffActive()) return;
          backgroundedAtMs = Date.now();
          watchedThroughBackground = active;
          if (app.os !== "android") return;
          cancelPause();
          pauseTimer = setTimeout(() => {
            pauseTimer = undefined;
            if (app.currentState() === "background" && !app.isHandoffActive() && !active) {
              emit("application-background");
            }
          }, ANDROID_BACKGROUND_PAUSE_AFTER_MS);
          return;
        }
        if (state === "active") {
          cancelPause();
          const wakeup = mobileApplicationActiveWakeup(
            backgroundedAtMs,
            Date.now(),
            app.os,
            watchedThroughBackground && active,
          );
          if (wakeup !== null) emit(wakeup);
          backgroundedAtMs = null;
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
