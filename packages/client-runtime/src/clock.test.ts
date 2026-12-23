import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  deadlineStore,
  durationClock,
  isClockPaused,
  minuteTick,
  recordServerClock,
  secondTick,
  setClockPaused,
  toServerClock,
} from "./clock.ts";

describe("deadlineStore", () => {
  afterEach(() => {
    setClockPaused(false);
    vi.useRealTimers();
  });

  it("flips once at the deadline and notifies every subscriber from one timer", () => {
    vi.useFakeTimers({ now: 10_000 });
    const store = deadlineStore(10_500);
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = store.subscribe(first);
    const unsubscribeSecond = deadlineStore(10_500).subscribe(second);
    expect(vi.getTimerCount()).toBe(1);
    expect(store.getSnapshot()).toBe(false);

    vi.advanceTimersByTime(499);
    expect(store.getSnapshot()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(store.getSnapshot()).toBe(true);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    unsubscribeFirst();
    unsubscribeSecond();
  });
});

describe("secondTick", () => {
  afterEach(() => {
    setClockPaused(false);
    vi.useRealTimers();
  });

  it("advances on wall-clock second boundaries", () => {
    vi.useFakeTimers({ now: 5_250 });
    const listener = vi.fn();
    const unsubscribe = secondTick.subscribe(listener);
    expect(secondTick.getSnapshot()).toBe(5_000);
    vi.advanceTimersByTime(749);
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(secondTick.getSnapshot()).toBe(6_000);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("setClockPaused", () => {
  afterEach(() => {
    setClockPaused(false);
    vi.useRealTimers();
  });

  it("clears tick timers, keeps subscribed snapshots stable while paused, and catches up on resume", () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 1, 12, 0, 5, 200) });
    const onSecond = vi.fn();
    const onMinute = vi.fn();
    const unsubSecond = secondTick.subscribe(onSecond);
    const unsubMinute = minuteTick.subscribe(onMinute);
    const pausedSecond = secondTick.getSnapshot();
    const pausedMinute = minuteTick.getSnapshot();
    expect(vi.getTimerCount()).toBe(2);

    setClockPaused(true);
    expect(isClockPaused()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    // Advance past a minute boundary while paused; subscribed snapshots stay frozen.
    vi.advanceTimersByTime(65_000);
    expect(secondTick.getSnapshot()).toBe(pausedSecond);
    expect(minuteTick.getSnapshot()).toBe(pausedMinute);
    expect(onSecond).not.toHaveBeenCalled();
    expect(onMinute).not.toHaveBeenCalled();

    // New subscribers added while paused do not arm timers.
    const lateListener = vi.fn();
    const unsubLate = secondTick.subscribe(lateListener);
    expect(vi.getTimerCount()).toBe(0);

    setClockPaused(false);
    expect(isClockPaused()).toBe(false);
    expect(secondTick.getSnapshot()).toBe(Date.UTC(2026, 0, 1, 12, 1, 10));
    expect(minuteTick.getSnapshot()).toBe("2026-01-01T12:01");
    expect(onSecond).toHaveBeenCalledTimes(1);
    expect(lateListener).toHaveBeenCalledTimes(1);
    expect(onMinute).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(2);

    // Resumed timers continue advancing normally.
    vi.advanceTimersByTime(1_000);
    expect(secondTick.getSnapshot()).toBe(Date.UTC(2026, 0, 1, 12, 1, 11));
    expect(onSecond).toHaveBeenCalledTimes(2);

    unsubSecond();
    unsubLate();
    unsubMinute();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("handles durationClock switching from tenths to seconds across a pause", () => {
    vi.useFakeTimers({ now: 1_000 });
    const duration = durationClock(EnvironmentId.make("pause"), 1_000);
    const seen: Array<number> = [];
    const onSecond = vi.fn();
    const unsubDuration = duration.subscribe(() => {
      seen.push(duration.getSnapshot());
    });
    const unsubSecond = secondTick.subscribe(onSecond);
    expect(vi.getTimerCount()).toBe(2);

    setClockPaused(true);
    expect(vi.getTimerCount()).toBe(0);

    // Cross the 10-second switchover while paused.
    vi.advanceTimersByTime(15_000);
    expect(duration.getSnapshot()).toBe(1_000);

    setClockPaused(false);
    // Coherent two-phase refresh: durationClock sees the updated secondTick value immediately,
    // detaches tenthSecondTick, and leaves only secondTick armed.
    expect(seen).toEqual([16_000]);
    expect(onSecond).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(1_000);
    expect(seen).toEqual([16_000, 17_000]);

    unsubDuration();
    unsubSecond();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("pauses deadlines without losing expired or future triggers on resume", () => {
    vi.useFakeTimers({ now: 20_000 });
    const expiredStore = deadlineStore(20_500);
    const futureStore = deadlineStore(25_000);
    const onExpired = vi.fn();
    const onFuture = vi.fn();
    const unsubExpired = expiredStore.subscribe(onExpired);
    const unsubFuture = futureStore.subscribe(onFuture);
    expect(vi.getTimerCount()).toBe(2);

    setClockPaused(true);
    expect(vi.getTimerCount()).toBe(0);

    // Subscribe to another deadline while paused; no timer is armed until resume.
    const subscribedPausedStore = deadlineStore(22_000);
    const onSubscribedPaused = vi.fn();
    const unsubPaused = subscribedPausedStore.subscribe(onSubscribedPaused);
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(3_000);
    expect(expiredStore.getSnapshot()).toBe(false);
    expect(subscribedPausedStore.getSnapshot()).toBe(false);
    expect(futureStore.getSnapshot()).toBe(false);
    expect(onExpired).not.toHaveBeenCalled();
    expect(onSubscribedPaused).not.toHaveBeenCalled();

    setClockPaused(false);
    expect(expiredStore.getSnapshot()).toBe(true);
    expect(subscribedPausedStore.getSnapshot()).toBe(true);
    expect(futureStore.getSnapshot()).toBe(false);
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(onSubscribedPaused).toHaveBeenCalledTimes(1);
    expect(onFuture).not.toHaveBeenCalled();
    // Only the future deadline remains armed (2s left).
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(1_999);
    expect(futureStore.getSnapshot()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(futureStore.getSnapshot()).toBe(true);
    expect(onFuture).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    unsubExpired();
    unsubPaused();
    unsubFuture();
  });
});

describe("server clock", () => {
  const HOUR = 3_600_000;

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["ahead", HOUR],
    ["behind", -HOUR],
  ])("times a duration the host started while its clock runs %s", (name, skewMs) => {
    const now = 10 * HOUR;
    vi.useFakeTimers({ now });
    const environmentId = EnvironmentId.make(`duration-${name}`);
    const startedAtMs = now + skewMs;
    recordServerClock(environmentId, {
      serverTimeMs: startedAtMs,
      requestedAtMs: now,
      receivedAtMs: now,
    });
    const clock = durationClock(environmentId, startedAtMs);
    const elapsedMs = () => clock.getSnapshot() - startedAtMs;
    const listener = vi.fn();
    const unsubscribe = clock.subscribe(listener);

    vi.advanceTimersByTime(300);
    expect(elapsedMs()).toBe(300);
    expect(listener).toHaveBeenCalledTimes(3);

    vi.advanceTimersByTime(9_700);
    expect(elapsedMs()).toBe(10_000);
    listener.mockClear();
    vi.advanceTimersByTime(2_500);
    expect(elapsedMs()).toBe(12_000);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("counts from a host clock running ahead, minus only the reply's latency", () => {
    const environmentId = EnvironmentId.make("ahead");
    recordServerClock(environmentId, {
      serverTimeMs: HOUR + 1_000,
      requestedAtMs: 900,
      receivedAtMs: 1_050,
    });
    expect(toServerClock(environmentId, 2_050)).toBe(HOUR + 2_000);
  });

  it("counts from a host clock running behind, minus only the request's latency", () => {
    const environmentId = EnvironmentId.make("behind");
    recordServerClock(environmentId, {
      serverTimeMs: 1_000,
      requestedAtMs: HOUR + 900,
      receivedAtMs: HOUR + 1_050,
    });
    expect(toServerClock(environmentId, HOUR + 1_900)).toBe(2_000);
  });
});
