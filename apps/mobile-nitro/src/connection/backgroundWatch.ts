import { Platform } from "nitro-ui-core";

import {
  currentAppState,
  lastBackgroundDurationMs,
  onAppActiveDeferred,
  onAppStateChange,
} from "../platform/deviceSignals.ts";
import { t3Platform } from "../platform/native.ts";
import { createBackgroundWatch } from "./backgroundWatch.logic.ts";

// This module loads with the app, so it stands for when the process started.
const processStartedAtMs = Date.now();

function supportsNativeBackgroundWatch(): boolean {
  if (Platform.OS !== "android") return false;
  try {
    return typeof t3Platform().startAndroidBackgroundWatch === "function";
  } catch {
    return false;
  }
}

export const backgroundWatch = createBackgroundWatch(
  {
    supported: supportsNativeBackgroundWatch(),
    start: () => t3Platform().startAndroidBackgroundWatch(),
    stop: () => t3Platform().stopAndroidBackgroundWatch(),
    onTick: (listener) => {
      t3Platform().setAndroidBackgroundWatchTickListener(listener);
      return () => {
        t3Platform().setAndroidBackgroundWatchTickListener(undefined);
      };
    },
  },
  {
    os: Platform.OS === "android" ? "android" : "ios",
    currentState: currentAppState,
    nativeBackgroundDurationMs: lastBackgroundDurationMs,
    onChange: onAppStateChange,
    onSettledActive: onAppActiveDeferred,
    processStartedAtMs,
  },
);
