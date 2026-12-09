import { AppState, Platform } from "react-native";

import {
  onAndroidBackgroundWatchTick,
  startAndroidBackgroundWatch,
  stopAndroidBackgroundWatch,
  supportsAndroidBackgroundWatch,
} from "../features/agent-awareness/androidNotifications";
import { subscribeAppActiveDeferred } from "../lib/appState";
import { isForegroundHandoffActive } from "../lib/foreground-handoff";
import { createBackgroundWatch } from "./background-watch.logic";

export const backgroundWatch = createBackgroundWatch(
  {
    supported: Platform.OS === "android" && supportsAndroidBackgroundWatch(),
    start: startAndroidBackgroundWatch,
    stop: stopAndroidBackgroundWatch,
    onTick: onAndroidBackgroundWatchTick,
  },
  {
    os: Platform.OS,
    currentState: () => AppState.currentState,
    onChange: (listener) => {
      const subscription = AppState.addEventListener("change", listener);
      return () => subscription.remove();
    },
    onSettledActive: subscribeAppActiveDeferred,
    isHandoffActive: isForegroundHandoffActive,
  },
);
