import { Platform } from "nitro-ui-core";

import { t3Platform } from "../../platform/native.ts";
import { currentAppUrlScheme } from "./pushRegistration.ts";

export function setAndroidLocalUpdatesEnabled(enabled: boolean): void {
  if (Platform.OS !== "android") return;
  t3Platform().setAndroidLocalUpdatesEnabled(enabled, currentAppUrlScheme());
}

export function showAndroidLocalActivity(data: Record<string, string>): void {
  if (Platform.OS !== "android") return;
  t3Platform().showAndroidLocalActivity(currentAppUrlScheme(), data);
}

export function androidIgnoresBatteryOptimizations(): boolean {
  if (Platform.OS !== "android") return true;
  try {
    return t3Platform().isAndroidIgnoringBatteryOptimizations();
  } catch {
    return true;
  }
}

export function requestAndroidBatteryOptimizationExemption(): boolean {
  if (Platform.OS !== "android") return false;
  try {
    return t3Platform().requestAndroidIgnoreBatteryOptimizations();
  } catch {
    return false;
  }
}
