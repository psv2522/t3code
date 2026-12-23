import { describe, expect, it } from "@effect/vitest";

import {
  ANDROID_BACKGROUND_RECONNECT_AFTER_MS,
  createForegroundReturnTracker,
  NITRO_LONG_BACKGROUND_AFTER_MS,
  resolveNitroApplicationActiveWakeup,
} from "./appStateWakeups.ts";

describe("resolveNitroApplicationActiveWakeup", () => {
  it("uses native background duration even when the JS background callback ran late on resume", () => {
    const resumeNowMs = 1_700_000_000_000;
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: 15 * 60 * 60 * 1_000,
        // Simulates iOS suspending before JS ran the queued `background` callback.
        fallbackBackgroundedAtMs: resumeNowMs - 5,
        nowMs: resumeNowMs,
      }),
    ).toBe("application-active-long");
  });

  it("classifies brief native background durations as probe", () => {
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: NITRO_LONG_BACKGROUND_AFTER_MS - 1,
        fallbackBackgroundedAtMs: 0,
        nowMs: 60_000,
      }),
    ).toBe("application-active-probe");
  });

  it("returns null when returning from inactive without backgrounding", () => {
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: undefined,
        fallbackBackgroundedAtMs: null,
        nowMs: 60_000,
      }),
    ).toBeNull();
  });

  it("falls back to JS timestamps when native duration is unavailable", () => {
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: undefined,
        fallbackBackgroundedAtMs: 1_000,
        nowMs: 1_000 + NITRO_LONG_BACKGROUND_AFTER_MS,
      }),
    ).toBe("application-active-long");
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: undefined,
        fallbackBackgroundedAtMs: 1_000,
        nowMs: 1_000 + NITRO_LONG_BACKGROUND_AFTER_MS - 1,
      }),
    ).toBe("application-active-probe");
  });

  it("does not treat the launch's first activation as a return from the background", () => {
    const launchedAtMs = 1_700_000_000_000;
    const input = {
      nativeBackgroundDurationMs: undefined,
      fallbackBackgroundedAtMs: launchedAtMs,
      launchedAtMs,
    };
    expect(resolveNitroApplicationActiveWakeup({ ...input, nowMs: launchedAtMs + 300 })).toBeNull();
    // Started in the background by the system, shown a minute later.
    expect(resolveNitroApplicationActiveWakeup({ ...input, nowMs: launchedAtMs + 60_000 })).toBe(
      "application-active-long",
    );
  });

  it("uses the longer Android reconnect threshold", () => {
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: undefined,
        fallbackBackgroundedAtMs: 1_000,
        nowMs: 1_000 + ANDROID_BACKGROUND_RECONNECT_AFTER_MS - 1,
        os: "android",
      }),
    ).toBe("application-active-probe");
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: undefined,
        fallbackBackgroundedAtMs: 1_000,
        nowMs: 1_000 + ANDROID_BACKGROUND_RECONNECT_AFTER_MS,
        os: "android",
      }),
    ).toBe("application-active-long");
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: ANDROID_BACKGROUND_RECONNECT_AFTER_MS - 1,
        fallbackBackgroundedAtMs: 0,
        nowMs: 120_000,
        os: "android",
      }),
    ).toBe("application-active-probe");
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: ANDROID_BACKGROUND_RECONNECT_AFTER_MS,
        fallbackBackgroundedAtMs: 0,
        nowMs: 120_000,
        os: "android",
      }),
    ).toBe("application-active-long");
  });

  it("probes instead of reconnecting when watched through a long background", () => {
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: 10 * 60_000,
        fallbackBackgroundedAtMs: 0,
        nowMs: 10 * 60_000,
        os: "android",
        watchedThroughBackground: true,
      }),
    ).toBe("application-active-probe");
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: undefined,
        fallbackBackgroundedAtMs: 1_000,
        nowMs: 1_000 + 10 * 60_000,
        os: "android",
        watchedThroughBackground: true,
      }),
    ).toBe("application-active-probe");
    // Launch and inactive guards still apply when watchedThroughBackground is true.
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: undefined,
        fallbackBackgroundedAtMs: null,
        nowMs: 60_000,
        os: "android",
        watchedThroughBackground: true,
      }),
    ).toBeNull();
    expect(
      resolveNitroApplicationActiveWakeup({
        nativeBackgroundDurationMs: undefined,
        fallbackBackgroundedAtMs: 1_000,
        nowMs: 1_300,
        launchedAtMs: 1_000,
        os: "android",
        watchedThroughBackground: true,
      }),
    ).toBeNull();
  });
});

describe("createForegroundReturnTracker", () => {
  it("counts a return from the background once, and not one from Control Center", () => {
    const returned = createForegroundReturnTracker("active");
    expect(["inactive", "active"].map(returned)).toEqual([false, false]);
    expect(["inactive", "background", "inactive", "active", "active"].map(returned)).toEqual([
      false,
      false,
      false,
      true,
      false,
    ]);
  });
});
