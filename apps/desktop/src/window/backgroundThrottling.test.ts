import { describe, expect, it, vi } from "vite-plus/test";

import { holdBackgroundThrottlingOff } from "./backgroundThrottling.ts";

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

describe("holdBackgroundThrottlingOff", () => {
  it("keeps a visible tab unthrottled after its frame capture ends", () => {
    const { contents, throttled } = makeContents();
    holdBackgroundThrottlingOff(contents, "visible", true);
    holdBackgroundThrottlingOff(contents, "frame-capture", true);
    holdBackgroundThrottlingOff(contents, "frame-capture", false);
    expect(throttled()).toBe(false);
  });

  it("throttles a hidden tab once its frame capture ends", () => {
    const { contents, throttled } = makeContents();
    holdBackgroundThrottlingOff(contents, "visible", false);
    holdBackgroundThrottlingOff(contents, "frame-capture", true);
    expect(throttled()).toBe(false);
    holdBackgroundThrottlingOff(contents, "frame-capture", false);
    expect(throttled()).toBe(true);
  });

  it("keeps a hidden server tab unthrottled after its frame capture ends", () => {
    const { contents, throttled } = makeContents();
    holdBackgroundThrottlingOff(contents, "server-tab", true);
    holdBackgroundThrottlingOff(contents, "frame-capture", true);
    holdBackgroundThrottlingOff(contents, "visible", false);
    holdBackgroundThrottlingOff(contents, "frame-capture", false);
    expect(throttled()).toBe(false);
  });

  it("throttles only when the last of several holds is released, in any order", () => {
    const { contents, setBackgroundThrottling } = makeContents();
    holdBackgroundThrottlingOff(contents, "first-reveal", true);
    holdBackgroundThrottlingOff(contents, "thread-popouts", true);
    holdBackgroundThrottlingOff(contents, "frame-capture", true);
    holdBackgroundThrottlingOff(contents, "first-reveal", false);
    holdBackgroundThrottlingOff(contents, "frame-capture", false);
    holdBackgroundThrottlingOff(contents, "frame-capture", false);
    holdBackgroundThrottlingOff(contents, "thread-popouts", false);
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
    holdBackgroundThrottlingOff(first.contents, "visible", true);
    holdBackgroundThrottlingOff(second.contents, "visible", false);
    expect(first.throttled()).toBe(false);
    expect(second.throttled()).toBe(true);
  });

  it("leaves a destroyed page alone", () => {
    const { contents, setBackgroundThrottling, destroy } = makeContents();
    holdBackgroundThrottlingOff(contents, "frame-capture", true);
    destroy();
    holdBackgroundThrottlingOff(contents, "frame-capture", false);
    expect(setBackgroundThrottling.mock.calls).toEqual([[false]]);
  });
});
