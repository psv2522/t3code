import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";

import { type BackgroundWatchWakeup, createBackgroundWatch } from "./backgroundWatch.logic.ts";

function harness(
  options: {
    os?: "ios" | "android";
    startSucceeds?: boolean;
    initialState?: string;
    processStartedAtMs?: number;
  } = {},
) {
  let state = options.initialState ?? "active";
  let startSucceeds = options.startSucceeds ?? true;
  let nativeDurationMs: number | undefined;
  const appListeners = new Set<(state: string) => void>();
  const settledListeners = new Set<() => void>();
  const tickListeners = new Set<() => void>();
  const native = {
    starts: 0,
    stops: 0,
  };
  const watch = createBackgroundWatch(
    {
      supported: true,
      start: () => {
        native.starts += 1;
        return startSucceeds;
      },
      stop: () => {
        native.stops += 1;
      },
      onTick: (listener) => {
        tickListeners.add(listener);
        return () => tickListeners.delete(listener);
      },
    },
    {
      os: options.os ?? "android",
      currentState: () => state,
      nativeBackgroundDurationMs: () => nativeDurationMs,
      onChange: (listener) => {
        appListeners.add(listener);
        return () => appListeners.delete(listener);
      },
      onSettledActive: (listener) => {
        settledListeners.add(listener);
        return () => settledListeners.delete(listener);
      },
      ...(options.processStartedAtMs === undefined
        ? {}
        : { processStartedAtMs: options.processStartedAtMs }),
    },
  );
  const wakeups: Array<BackgroundWatchWakeup> = [];
  const unsubscribe = watch.subscribeWakeups((wakeup) => wakeups.push(wakeup));
  return {
    watch,
    native,
    wakeups,
    unsubscribe,
    tickListeners,
    appState(next: string) {
      state = next;
      for (const listener of appListeners) listener(next);
      if (next === "active") for (const listener of settledListeners) listener();
    },
    tick() {
      for (const listener of tickListeners) listener();
    },
    setStartSucceeds(next: boolean) {
      startSucceeds = next;
    },
    setNativeDurationMs(next: number | undefined) {
      nativeDurationMs = next;
    },
  };
}

describe("createBackgroundWatch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts and stops the native service once", () => {
    const h = harness();
    h.watch.start({ shouldNudge: () => true });
    h.watch.start({ shouldNudge: () => true });
    expect(h.native.starts).toBe(1);
    expect(h.watch.isActive()).toBe(true);
    h.watch.stop();
    h.watch.stop();
    expect(h.native.stops).toBe(1);
    expect(h.watch.isActive()).toBe(false);
    expect(h.tickListeners.size).toBe(0);
  });

  it("retries a refused start when the app returns to the foreground", () => {
    const h = harness({ startSucceeds: false });
    h.watch.start({ shouldNudge: () => true });
    expect(h.watch.isActive()).toBe(false);
    h.setStartSucceeds(true);
    h.appState("background");
    h.appState("active");
    expect(h.native.starts).toBe(2);
    expect(h.watch.isActive()).toBe(true);
    h.appState("background");
    h.appState("active");
    expect(h.native.starts).toBe(2);
  });

  it("pauses connections after the Android grace period", async () => {
    const h = harness();
    h.appState("background");
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.wakeups).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.wakeups).toEqual(["application-background"]);
    h.appState("active");
    expect(h.wakeups).toEqual(["application-background", "application-active-probe"]);
  });

  it("does not pause on iOS or on a quick return", async () => {
    const ios = harness({ os: "ios" });
    ios.appState("background");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ios.wakeups).toEqual([]);

    const quick = harness();
    quick.appState("background");
    await vi.advanceTimersByTimeAsync(10_000);
    quick.appState("active");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(quick.wakeups).toEqual(["application-active-probe"]);
  });

  it("keeps connections alive in the background while the watch runs", async () => {
    const h = harness();
    h.watch.start({ shouldNudge: () => true });
    h.appState("background");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.wakeups).toEqual([]);
    h.appState("active");
    expect(h.wakeups).toEqual(["application-active-probe"]);
  });

  it("reconnects after a long background if the watch stopped in between", async () => {
    const h = harness();
    h.watch.start({ shouldNudge: () => true });
    h.appState("background");
    h.watch.stop();
    h.watch.start({ shouldNudge: () => true });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    h.appState("active");
    expect(h.wakeups).toEqual(["application-active-long"]);
  });

  it("nudges connections on native ticks only in the background and when asked", () => {
    let disconnected = false;
    const h = harness();
    h.watch.start({ shouldNudge: () => disconnected });
    h.appState("background");
    h.tick();
    expect(h.wakeups).toEqual([]);
    disconnected = true;
    h.tick();
    expect(h.wakeups).toEqual(["network-changed"]);
    h.appState("active");
    h.tick();
    expect(h.wakeups).toEqual(["network-changed", "application-active-probe"]);
    h.watch.stop();
    h.appState("background");
    h.tick();
    expect(h.wakeups).toEqual(["network-changed", "application-active-probe"]);
  });

  it("stops emitting and clears its timer once unsubscribed", async () => {
    const h = harness();
    h.watch.start({ shouldNudge: () => true });
    h.watch.stop();
    h.appState("background");
    h.unsubscribe();
    await vi.advanceTimersByTimeAsync(60_000);
    h.appState("active");
    expect(h.wakeups).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves native background duration and cold-start activation guards", async () => {
    const startedAt = 1_700_000_000_000;
    vi.setSystemTime(startedAt);
    const coldStart = harness({
      os: "ios",
      initialState: "background",
      processStartedAtMs: startedAt,
    });
    await vi.advanceTimersByTimeAsync(300);
    coldStart.appState("active");
    expect(coldStart.wakeups).toEqual([]);

    coldStart.appState("background");
    coldStart.setNativeDurationMs(15 * 60 * 60 * 1_000);
    await vi.advanceTimersByTimeAsync(5);
    coldStart.appState("active");
    expect(coldStart.wakeups).toEqual(["application-active-long"]);
  });
});
