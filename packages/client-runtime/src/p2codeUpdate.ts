/* oxlint-disable t3code/no-untranslated-copy -- p2code is the owner's English-only build */
// oxlint-disable effecttsgo/global-timers -- Client polling runs outside an Effect runtime.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isP2codeUpdateRunning,
  type P2codeUpdateAction,
  type P2codeUpdateInput,
  type P2codeUpdateResult,
} from "@t3tools/contracts/p2codeUpdate";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { type AtomCommand, runAtomCommand, squashAtomCommandFailure } from "./state/runtime.ts";

export interface P2codeStartOptions {
  /** Also build the Android APK and send it to the phone once the install is done. */
  readonly android?: boolean;
}

export type P2codeUpdateCall = (
  action: P2codeUpdateAction,
  options?: P2codeStartOptions,
) => Promise<P2codeUpdateResult>;

const WATCH_INTERVAL_MS = 2_000;
const DISCOVERY_INTERVAL_MS = 30_000;
const AUTO_CHECK_INTERVAL_MS = 30 * 60_000;
const REPORTED_FAILURE_KEY = "p2code-update-reported-failure";

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const LOCAL_CHANGES_LABEL = "p2code changes made since the last install";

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
    ...(upstreamCommits > 0 ? [plural(upstreamCommits, "new upstream commit")] : []),
    ...(result.localChanges === true ? [LOCAL_CHANGES_LABEL] : []),
  ];
  return changes.length === 0 ? { kind: "up-to-date" } : { kind: "available", changes };
}

export interface P2codeChangelogSection {
  readonly title: string;
  readonly items: ReadonlyArray<string>;
  readonly omitted: number;
}

/** What an update would bring in, for a hover summary. Unlike the check outcome, it ignores uncommitted changes. */
export function p2codeChangelog(result: P2codeUpdateResult): ReadonlyArray<P2codeChangelogSection> {
  if (isP2codeUpdateRunning(result.phase)) return [];
  const upstreamCommits = result.upstreamCommits ?? 0;
  const upstream = (result.upstreamSubjects ?? []).map((subject) =>
    subject.replace(/\s*\(#\d+\)$/, ""),
  );
  return [
    ...(upstreamCommits > 0
      ? [
          {
            title: plural(upstreamCommits, "new upstream commit"),
            items: upstream,
            omitted: Math.max(0, upstreamCommits - upstream.length),
          },
        ]
      : []),
    ...(result.localChanges === true
      ? [{ title: LOCAL_CHANGES_LABEL, items: result.localSubjects ?? [], omitted: 0 }]
      : []),
  ];
}

export function describeP2codeUpdate(result: P2codeUpdateResult): string | null {
  switch (result.phase) {
    case "syncing":
      return "Syncing with upstream…";
    case "building":
      return result.message ?? "Building the update…";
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

export function makeP2codeUpdateCall(
  registry: AtomRegistry.AtomRegistry,
  command: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: P2codeUpdateInput },
    P2codeUpdateResult,
    unknown
  >,
  environmentId: EnvironmentId,
  startInput?: Omit<P2codeUpdateInput, "action">,
): P2codeUpdateCall {
  return async (action, options) => {
    const result = await runAtomCommand(
      registry,
      command,
      {
        environmentId,
        input:
          action === "start"
            ? { ...startInput, ...(options?.android === true ? { android: true } : {}), action }
            : { action },
      },
      { reportFailure: false },
    );
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
    return result.value;
  };
}

export interface P2codeUpdaterStorage {
  readonly get: (key: string) => string | null;
  readonly set: (key: string, value: string) => void;
  readonly remove: (key: string) => void;
}

export interface P2codeUpdaterSnapshot {
  readonly progress: P2codeUpdateResult | null;
  readonly checked: P2codeUpdateResult | null;
  readonly checking: boolean;
}

export interface P2codeUpdater {
  readonly getSnapshot: () => P2codeUpdaterSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** `confirm` resolves `false` to cancel, `true` to update, or options to update with extras. */
  readonly check: (options?: {
    readonly confirm?: (changes: ReadonlyArray<string>) => Promise<boolean | P2codeStartOptions>;
  }) => Promise<P2codeCheckOutcome>;
  readonly start: (options?: P2codeStartOptions) => Promise<P2codeUpdateResult>;
  readonly refresh: () => void;
  readonly setActive: (active: boolean) => void;
  readonly dispose: () => void;
}

const memoryStorage = (): P2codeUpdaterStorage => {
  const values = new Map<string, string>();
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => void values.set(key, value),
    remove: (key) => void values.delete(key),
  };
};

const failureKey = (result: P2codeUpdateResult) =>
  JSON.stringify([result.message, result.threadId]);

/**
 * Owns one server's update lifecycle. Status errors only delay the next poll, since the server
 * restarts to install. `onComplete` fires when a followed update finishes, and once per distinct
 * failure across `storage`.
 */
export function createP2codeUpdater(input: {
  readonly call: P2codeUpdateCall;
  readonly storage?: P2codeUpdaterStorage;
  readonly active?: boolean;
  /** Checks for an update on the first poll and every half hour after, so `checked` stays current. */
  readonly autoCheck?: boolean;
  readonly onComplete?: (result: P2codeUpdateResult) => void;
}): P2codeUpdater {
  const storage = input.storage ?? memoryStorage();
  const listeners = new Set<() => void>();
  let snapshot: P2codeUpdaterSnapshot = { progress: null, checked: null, checking: false };
  let active = input.active ?? true;
  let disposed = false;
  let polling = false;
  let refreshRequested = false;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let checking: Promise<P2codeCheckOutcome> | null = null;
  let confirm: NonNullable<Parameters<P2codeUpdater["check"]>[0]>["confirm"];
  let starting: Promise<P2codeUpdateResult> | null = null;
  let checkDue = input.autoCheck === true;
  let checkDueTimer: ReturnType<typeof setTimeout> | undefined;

  const setSnapshot = (next: Partial<P2codeUpdaterSnapshot>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };

  const publish = (result: P2codeUpdateResult) => {
    if (disposed) return;
    const wasRunning = snapshot.progress !== null && isP2codeUpdateRunning(snapshot.progress.phase);
    const running = isP2codeUpdateRunning(result.phase);
    if (running) storage.remove(REPORTED_FAILURE_KEY);
    setSnapshot(running ? { progress: result, checked: null } : { progress: result });
    if (result.phase === "failed") {
      const key = failureKey(result);
      if (storage.get(REPORTED_FAILURE_KEY) === key) return;
      storage.set(REPORTED_FAILURE_KEY, key);
      input.onComplete?.(result);
    } else if (wasRunning && result.phase === "done") {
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
    const running = snapshot.progress !== null && isP2codeUpdateRunning(snapshot.progress.phase);
    if (checkDue && !running) check().catch(() => {});
    timer = setTimeout(
      () => void poll(),
      refreshRequested ? 0 : running ? WATCH_INTERVAL_MS : DISCOVERY_INTERVAL_MS,
    );
  };

  const refresh = () => {
    if (disposed) return;
    clearTimer();
    refreshRequested = true;
    void poll();
  };

  const adopt = (result: P2codeUpdateResult) => {
    revision++;
    publish(result);
    refresh();
  };

  const start = (options?: P2codeStartOptions) => {
    starting ??= input
      .call("start", options)
      .then((result) => {
        checkDue = input.autoCheck === true;
        setSnapshot({ checked: null });
        adopt(result);
        return result;
      })
      .finally(() => {
        starting = null;
      });
    return starting;
  };

  const check: P2codeUpdater["check"] = (options) => {
    confirm ??= options?.confirm;
    if (checking !== null) return checking;
    checkDue = false;
    if (input.autoCheck === true) {
      clearTimeout(checkDueTimer);
      checkDueTimer = setTimeout(() => {
        checkDue = true;
      }, AUTO_CHECK_INTERVAL_MS);
    }
    setSnapshot({ checking: true });
    checking = (async () => {
      try {
        const result = await input.call("check");
        setSnapshot({ checked: result });
        if (isP2codeUpdateRunning(result.phase)) adopt(result);
        const outcome = resolveP2codeCheck(result);
        if (outcome.kind === "available" && confirm !== undefined && !disposed) {
          const choice = await confirm(outcome.changes);
          if (choice !== false) await start(choice === true ? undefined : choice);
        }
        return outcome;
      } finally {
        checking = null;
        confirm = undefined;
        setSnapshot({ checking: false });
      }
    })();
    return checking;
  };

  refresh();

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    check,
    start,
    refresh,
    setActive(next) {
      if (disposed || active === next) return;
      active = next;
      if (active) refresh();
      else clearTimer();
    },
    dispose() {
      disposed = true;
      clearTimer();
      clearTimeout(checkDueTimer);
      listeners.clear();
    },
  };
}
