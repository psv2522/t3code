import type * as Electron from "electron";

import { WINDOW_HIDDEN_STATE_CHANNEL } from "../ipc/channels.ts";

export type BackgroundThrottlingHold =
  | "first-reveal"
  | "frame-capture"
  | "thread-popouts"
  | "visible"
  | "server-tab";

type ThrottledContents = Pick<Electron.WebContents, "setBackgroundThrottling" | "isDestroyed">;

const holds = new WeakMap<ThrottledContents, Set<BackgroundThrottlingHold>>();
const toldHidden = new WeakSet<Electron.WebContents>();

/** Reading the state of a crashed page's frame throws. */
const pageVisibility = ({ mainFrame }: Electron.WebContents) =>
  mainFrame.isDestroyed() ? undefined : mainFrame.visibilityState;

const isThrottledAfter = (
  contents: ThrottledContents,
  reason: BackgroundThrottlingHold,
  held: boolean,
) => {
  let reasons = holds.get(contents);
  if (!reasons) {
    reasons = new Set();
    holds.set(contents, reasons);
  }
  if (held) reasons.add(reason);
  else reasons.delete(reason);
  return reasons.size === 0;
};

/**
 * Keeps a page running while `reason` needs it. Chromium has one throttling switch per page, so
 * every caller holds it by name here and throttling returns when the last hold is released.
 */
export function holdGuestBackgroundThrottlingOff(
  contents: ThrottledContents,
  reason: BackgroundThrottlingHold,
  held: boolean,
): void {
  if (contents.isDestroyed()) return;
  contents.setBackgroundThrottling(isThrottledAfter(contents, reason, held));
}

/** The same hold for an app window, whose renderer tracks whether its window is in view. */
export function holdBackgroundThrottlingOff(
  contents: Electron.WebContents,
  reason: BackgroundThrottlingHold,
  held: boolean,
): void {
  if (contents.isDestroyed()) return;
  const throttled = isThrottledAfter(contents, reason, held);
  // An unthrottled page reads as visible, so a hidden one is told first that nobody came back.
  if (!throttled && pageVisibility(contents) === "hidden") {
    toldHidden.add(contents);
    contents.send(WINDOW_HIDDEN_STATE_CHANNEL, true);
  }
  contents.setBackgroundThrottling(throttled);
  // Still visible once throttled: the window came into view during the hold.
  if (throttled && toldHidden.delete(contents) && pageVisibility(contents) === "visible") {
    contents.send(WINDOW_HIDDEN_STATE_CHANNEL, false);
  }
}
