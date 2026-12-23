import type * as Electron from "electron";

export type BackgroundThrottlingHold =
  | "first-reveal"
  | "frame-capture"
  | "thread-popouts"
  | "visible"
  | "server-tab";

type ThrottledContents = Pick<Electron.WebContents, "setBackgroundThrottling" | "isDestroyed">;

const holds = new WeakMap<ThrottledContents, Set<BackgroundThrottlingHold>>();

/**
 * Keeps a page running while `reason` needs it. Chromium has one throttling switch per page, so
 * every caller holds it by name here and throttling returns when the last hold is released.
 */
export function holdBackgroundThrottlingOff(
  contents: ThrottledContents,
  reason: BackgroundThrottlingHold,
  held: boolean,
): void {
  if (contents.isDestroyed()) return;
  let reasons = holds.get(contents);
  if (!reasons) {
    reasons = new Set();
    holds.set(contents, reasons);
  }
  if (held) reasons.add(reason);
  else reasons.delete(reason);
  contents.setBackgroundThrottling(reasons.size === 0);
}
