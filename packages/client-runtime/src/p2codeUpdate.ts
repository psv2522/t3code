/* oxlint-disable t3code/no-untranslated-copy -- p2code is the owner's English-only build */
// @effect-diagnostics globalTimers:off - Client polling runs outside an Effect runtime.
import {
  isP2codeUpdateRunning,
  type P2codeUpdateAction,
  type P2codeUpdateResult,
} from "@t3tools/contracts";

export type P2codeUpdateCall = (action: P2codeUpdateAction) => Promise<P2codeUpdateResult>;

const WATCH_INTERVAL_MS = 2_000;
const DISCOVERY_INTERVAL_MS = 30_000;
const WATCH_MAX_POLLS = 1_800;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export type P2codeCheckOutcome =
  | { readonly kind: "up-to-date" }
  | { readonly kind: "dirty" }
  | { readonly kind: "running" }
  | { readonly kind: "available"; readonly changes: ReadonlyArray<string> };

export function resolveP2codeCheck(result: P2codeUpdateResult): P2codeCheckOutcome {
  if (isP2codeUpdateRunning(result.phase)) return { kind: "running" };
  if (result.dirty === true) return { kind: "dirty" };
  const upstreamCommits = result.upstreamCommits ?? 0;
  const changes = [
    ...(upstreamCommits > 0 ? [`${plural(upstreamCommits, "new upstream commit")}`] : []),
    ...(result.localChanges === true ? ["p2code changes made since the last install"] : []),
  ];
  return changes.length === 0 ? { kind: "up-to-date" } : { kind: "available", changes };
}

export function describeP2codeUpdate(result: P2codeUpdateResult): string | null {
  switch (result.phase) {
    case "syncing":
      return "Syncing with upstream…";
    case "building":
      return "Building the update…";
    case "installing":
      return "Installing. T3 Code restarts…";
    case "conflict":
      return "A thread is fixing a problem with the update…";
    case "failed":
      return result.message ?? "The update failed.";
    case "done":
    case "idle":
      return null;
  }
}

export function createP2codeUpdateWatcher(input: {
  readonly call: P2codeUpdateCall;
  readonly onProgress: (result: P2codeUpdateResult) => void;
  readonly onComplete?: (result: P2codeUpdateResult) => void;
  readonly active?: boolean;
}) {
  let active = input.active ?? true;
  let disposed = false;
  let polling = false;
  let refreshRequested = false;
  let revision = 0;
  let progress: P2codeUpdateResult | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const publish = (result: P2codeUpdateResult) => {
    const wasRunning = progress !== null && isP2codeUpdateRunning(progress.phase);
    progress = result;
    input.onProgress(result);
    if (result.phase === "failed" || (wasRunning && result.phase === "done")) {
      input.onComplete?.(result);
    }
  };
  const clearTimer = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const poll = async () => {
    if (disposed || !active || polling) return;
    clearTimer();
    polling = true;
    refreshRequested = false;
    const started = revision;
    const result = await input.call("status").catch(() => null);
    polling = false;
    if (disposed || !active) return;
    if (result !== null && started === revision) publish(result);
    timer = setTimeout(
      () => void poll(),
      refreshRequested
        ? 0
        : progress !== null && isP2codeUpdateRunning(progress.phase)
          ? WATCH_INTERVAL_MS
          : DISCOVERY_INTERVAL_MS,
    );
  };
  const refresh = () => {
    if (disposed) return;
    clearTimer();
    refreshRequested = true;
    void poll();
  };
  refresh();
  return {
    refresh,
    update(result: P2codeUpdateResult) {
      if (disposed) return;
      revision++;
      publish(result);
      refresh();
    },
    setActive(next: boolean) {
      if (disposed || active === next) return;
      active = next;
      if (active) refresh();
      else clearTimer();
    },
    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}

/**
 * Follows a started update to its end. Polling errors are expected while the server restarts
 * to install, so they only delay the next poll. Returns null when aborted or out of polls.
 */
export async function watchP2codeUpdate(input: {
  readonly call: P2codeUpdateCall;
  readonly onProgress: (result: P2codeUpdateResult) => void;
  readonly signal?: AbortSignal;
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}): Promise<P2codeUpdateResult | null> {
  const wait = input.wait ?? waitFor;
  const signal = input.signal ?? new AbortController().signal;
  for (let poll = 0; poll < WATCH_MAX_POLLS; poll++) {
    if (signal.aborted) return null;
    const result = await input.call("status").catch(() => null);
    if (signal.aborted) return null;
    if (result !== null) {
      input.onProgress(result);
      if (!isP2codeUpdateRunning(result.phase)) return result;
    }
    await wait(WATCH_INTERVAL_MS, signal);
  }
  return null;
}

export async function attachP2codeUpdate(input: {
  readonly call: P2codeUpdateCall;
  readonly onProgress: (result: P2codeUpdateResult) => void;
  readonly signal: AbortSignal;
}): Promise<P2codeUpdateResult | null> {
  const status = await input.call("status");
  if (input.signal.aborted) return null;
  input.onProgress(status);
  return isP2codeUpdateRunning(status.phase) ? watchP2codeUpdate(input) : status;
}

function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
  });
}
