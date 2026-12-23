import { describe, expect, it, vi } from "vite-plus/test";

import { holdGuestBackgroundThrottlingOff } from "./backgroundThrottling.ts";

const makeContents = () => {
  let destroyed = false;
  const setBackgroundThrottling = vi.fn<(allowed: boolean) => void>();
  return {
    contents: { setBackgroundThrottling, isDestroyed: () => destroyed },
    setBackgroundThrottling,
    destroy: () => {
      destroyed = true;
    },
    throttled: () => setBackgroundThrottling.mock.lastCall?.[0],
  };
};

describe("holdGuestBackgroundThrottlingOff", () => {
  it("keeps a visible tab unthrottled after its frame capture ends", () => {
    const { contents, throttled } = makeContents();
    holdGuestBackgroundThrottlingOff(contents, "visible", true);
    holdGuestBackgroundThrottlingOff(contents, "frame-capture", true);
    holdGuestBackgroundThrottlingOff(contents, "frame-capture", false);
    expect(throttled()).toBe(false);
  });

  it("throttles a hidden tab once its frame capture ends", () => {
    const { contents, throttled } = makeContents();
    holdGuestBackgroundThrottlingOff(contents, "visible", false);
    holdGuestBackgroundThrottlingOff(contents, "frame-capture", true);
    expect(throttled()).toBe(false);
    holdGuestBackgroundThrottlingOff(contents, "frame-capture", false);
    expect(throttled()).toBe(true);
  });

  it("keeps a hidden server tab unthrottled after its frame capture ends", () => {
    const { contents, throttled } = makeContents();
    holdGuestBackgroundThrottlingOff(contents, "server-tab", true);
    holdGuestBackgroundThrottlingOff(contents, "frame-capture", true);
    holdGuestBackgroundThrottlingOff(contents, "visible", false);
    holdGuestBackgroundThrottlingOff(contents, "frame-capture", false);
    expect(throttled()).toBe(false);
  });

  it("throttles only when the last of several holds is released, in any order", () => {
    const { contents, setBackgroundThrottling } = makeContents();
    holdGuestBackgroundThrottlingOff(contents, "first-reveal", true);
    holdGuestBackgroundThrottlingOff(contents, "thread-popouts", true);
    holdGuestBackgroundThrottlingOff(contents, "frame-capture", true);
    holdGuestBackgroundThrottlingOff(contents, "first-reveal", false);
    holdGuestBackgroundThrottlingOff(contents, "frame-capture", false);
    holdGuestBackgroundThrottlingOff(contents, "frame-capture", false);
    holdGuestBackgroundThrottlingOff(contents, "thread-popouts", false);
    expect(setBackgroundThrottling.mock.calls).toEqual([
      [false],
      [false],
      [false],
      [false],
      [false],
      [false],
      [true],
    ]);
  });

  it("tracks each page's holds separately", () => {
    const first = makeContents();
    const second = makeContents();
    holdGuestBackgroundThrottlingOff(first.contents, "visible", true);
    holdGuestBackgroundThrottlingOff(second.contents, "visible", false);
    expect(first.throttled()).toBe(false);
    expect(second.throttled()).toBe(true);
  });

  it("leaves a destroyed page alone", () => {
    const { contents, setBackgroundThrottling, destroy } = makeContents();
    holdGuestBackgroundThrottlingOff(contents, "frame-capture", true);
    destroy();
    holdGuestBackgroundThrottlingOff(contents, "frame-capture", false);
    expect(setBackgroundThrottling.mock.calls).toEqual([[false]]);
  });
});
