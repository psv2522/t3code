import { useAtomValue } from "@effect/atom-react";
import {
  createP2codeUpdater,
  describeP2codeUpdate,
  makeP2codeUpdateCall,
  p2codeChangelog,
  type P2codeChangelogSection,
  type P2codeUpdater,
  type P2codeUpdaterSnapshot,
  type P2codeUpdaterStorage,
} from "@t3tools/client-runtime/p2codeUpdate";
import {
  isP2codeUpdateRunning,
  type EnvironmentId,
  type P2codeUpdateResult,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import { isElectron } from "../../env";
import { ensureLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useServerConfigs } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { environmentPresentations, useEnvironmentPresentation } from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { serverEnvironment } from "../../state/server";
import { stackedThreadToast, toastManager } from "../ui/toast";

const IDLE_SNAPSHOT: P2codeUpdaterSnapshot = { progress: null, checked: null, checking: false };

const p2codeUpdaterSnapshotAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(IDLE_SNAPSHOT).pipe(
    Atom.keepAlive,
    Atom.withLabel(`web-p2code-updater-snapshot:${environmentId}`),
  ),
);

const updaters = new Map<EnvironmentId, P2codeUpdater>();

const isVisible = () => document.visibilityState !== "hidden";

const report = (type: "info" | "error" | "success", title: string, description: string) =>
  toastManager.add(stackedThreadToast({ type, title, description }));

function reportOutcome(result: P2codeUpdateResult) {
  if (result.phase === "failed") {
    report("error", "Update failed", describeP2codeUpdate(result) ?? "The update failed.");
  } else {
    report("success", "p2code updated", result.message ?? "T3 Code is up to date.");
  }
}

function localStorageFor(environmentId: EnvironmentId): P2codeUpdaterStorage {
  const scoped = (key: string) => `${key}:${environmentId}`;
  return {
    get: (key) => {
      try {
        return window.localStorage.getItem(scoped(key));
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      try {
        window.localStorage.setItem(scoped(key), value);
      } catch {}
    },
    remove: (key) => {
      try {
        window.localStorage.removeItem(scoped(key));
      } catch {}
    },
  };
}

function updaterFor(environmentId: EnvironmentId): P2codeUpdater {
  const existing = updaters.get(environmentId);
  if (existing) return existing;
  if (updaters.size === 0) {
    document.addEventListener("visibilitychange", () => {
      for (const updater of updaters.values()) updater.setActive(isVisible());
    });
  }
  const updater = createP2codeUpdater({
    call: makeP2codeUpdateCall(
      appAtomRegistry,
      serverEnvironment.p2codeUpdate,
      environmentId,
      isElectron ? { relaunchApp: true } : undefined,
    ),
    storage: localStorageFor(environmentId),
    active: isVisible(),
    autoCheck: isElectron,
    onComplete: reportOutcome,
  });
  updater.subscribe(() =>
    appAtomRegistry.set(p2codeUpdaterSnapshotAtom(environmentId), updater.getSnapshot()),
  );
  updaters.set(environmentId, updater);
  return updater;
}

export function useP2codeUpdateProgress(): P2codeUpdateResult | null {
  const primaryId = usePrimaryEnvironmentId();
  const configs = useServerConfigs();
  const environmentId = resolveP2codeEnvironmentId(configs, primaryId);
  const { presentation } = useEnvironmentPresentation(environmentId);
  const connectionPhase = presentation?.connection.phase;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the selected server's update job, refreshing as soon as it reconnects
  useEffect(() => {
    if (environmentId === null || connectionPhase !== "connected") return;
    const existing = updaters.get(environmentId);
    if (existing) existing.refresh();
    else updaterFor(environmentId);
  }, [environmentId, connectionPhase]);
  const { progress } = useAtomValue(p2codeUpdaterSnapshotAtom(environmentId));
  return progress !== null && isP2codeUpdateRunning(progress.phase) ? progress : null;
}

/** What the next update brings in, once a check found something. Only the desktop sidebar offers it. */
export function useP2codeChangelog(): ReadonlyArray<P2codeChangelogSection> | null {
  const primaryId = usePrimaryEnvironmentId();
  const configs = useServerConfigs();
  const { checked } = useAtomValue(
    p2codeUpdaterSnapshotAtom(resolveP2codeEnvironmentId(configs, primaryId)),
  );
  if (!isElectron || checked === null) return null;
  const sections = p2codeChangelog(checked);
  return sections.length === 0 ? null : sections;
}

function resolveP2codeEnvironmentId(
  configs: ReturnType<typeof useServerConfigs>,
  primaryId: EnvironmentId | null,
): EnvironmentId | null {
  const supports = (id: EnvironmentId) =>
    configs.get(id)?.environment.capabilities.p2codeUpdate === true;
  if (primaryId !== null && supports(primaryId)) return primaryId;
  for (const id of configs.keys()) {
    if (supports(id)) return id;
  }
  return null;
}

export function useP2codeAvailable(): boolean {
  const primaryId = usePrimaryEnvironmentId();
  const serverConfigs = useServerConfigs();
  return resolveP2codeEnvironmentId(serverConfigs, primaryId) !== null;
}

const confirmUpdate = (changes: ReadonlyArray<string>) =>
  ensureLocalApi().dialogs.confirm(
    // oxlint-disable-next-line t3code/no-untranslated-copy -- the owner's build is English only
    `Update p2code?\n\n${changes.map((change) => `• ${change}`).join("\n")}\n\nThis syncs, builds and installs in the background. T3 Code restarts when the install finishes.`,
  );

/** Checks the connected p2code server for updates, asks once, then runs the whole update in the background. */
export async function checkAndStartP2codeUpdate(): Promise<void> {
  const environmentId = resolveP2codeEnvironmentId(
    appAtomRegistry.get(environmentPresentations.serverConfigsAtom),
    appAtomRegistry.get(primaryEnvironmentIdAtom),
  );
  if (environmentId === null) {
    report("info", "Updates unavailable", "No connected T3 Code server updates from p2code.");
    return;
  }
  try {
    const outcome = await updaterFor(environmentId).check({ confirm: confirmUpdate });
    if (outcome.kind === "up-to-date") {
      report(
        "info",
        "p2code is up to date",
        "No new upstream changes, and nothing new in p2code since the last install.",
      );
    } else if (outcome.kind === "dirty") {
      report(
        "info",
        "Commit your p2code changes first",
        "The p2code repo has uncommitted changes, so an update cannot start.",
      );
    }
  } catch (error) {
    report(
      "error",
      "Could not update",
      error instanceof Error ? error.message : "The update failed.",
    );
  }
}
