import type { Wakeups } from "@t3tools/client-runtime/connection";
import type { PlatformOSType } from "react-native";

export const ANDROID_BACKGROUND_PAUSE_AFTER_MS = 30_000;
export const ANDROID_BACKGROUND_RECONNECT_AFTER_MS = 60_000;
export const MOBILE_BACKGROUND_RECONNECT_AFTER_MS = 10_000;

export type MobileApplicationActiveWakeup = Extract<
  Wakeups.ConnectionWakeup,
  "application-active-probe" | "application-active-long"
>;

export function mobileBackgroundReconnectAfterMs(os: PlatformOSType): number {
  return os === "android"
    ? ANDROID_BACKGROUND_RECONNECT_AFTER_MS
    : MOBILE_BACKGROUND_RECONNECT_AFTER_MS;
}

export function mobileApplicationActiveWakeup(
  backgroundedAtMs: number | null,
  activeAtMs: number,
  os: PlatformOSType,
  /** Android's background watch kept the socket open and serviced the whole time. */
  watchedThroughBackground = false,
): MobileApplicationActiveWakeup | null {
  // iOS goes inactive without suspending for Control Center, alerts, and the app switcher.
  if (backgroundedAtMs === null) return null;
  // A watched socket kept receiving, so its data is current: probe it instead of
  // replacing a healthy socket on unlock.
  if (watchedThroughBackground) return "application-active-probe";
  return activeAtMs - backgroundedAtMs >= mobileBackgroundReconnectAfterMs(os)
    ? "application-active-long"
    : "application-active-probe";
}
