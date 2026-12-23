import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { backgroundWatch } from "../../connection/backgroundWatch.ts";
import { m } from "../../i18n/messages.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { environmentCatalog, environmentShell } from "../../state/environments.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  connectedEnvironmentIdsAtom,
  environmentServerConfigsAtom,
} from "../../state/threadList.ts";
import { setAndroidLocalUpdatesEnabled, showAndroidLocalActivity } from "./androidNotifications.ts";
import {
  advanceLocalActivityWatch,
  buildLocalActivityPayload,
  collectLocalActivityRows,
  INITIAL_LOCAL_ACTIVITY_WATCH_STATE,
  isRoutineLocalActivityChange,
  type LocalActivityRow,
  localActivityPayloadSignature,
} from "./localAgentActivity.ts";
import { pushRegistrationAtom } from "./pushRegistration.ts";
import { threadModelResolverFor } from "./threadModelDisplay.ts";

const REPOST_AFTER_MS = 30 * 60_000;
// On screen the app shows the same state, so the card catches up at this pace instead of per update.
const FOREGROUND_PROCESS_DELAY_MS = 5_000;
// Skipped routine updates are not timed for later: screen-off timers stall. The next update posts.
const MIN_BACKGROUND_NON_ALERT_UPDATE_MS = 3_000;
const EMPTY_PAYLOAD = buildLocalActivityPayload([], 0);

const shellSnapshotsAtom = Atom.make((get) => {
  const snapshots = new Map<EnvironmentId, OrchestrationV2ShellSnapshot>();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const { snapshot } = get(environmentShell.stateValueAtom(environmentId));
    if (Option.isSome(snapshot)) snapshots.set(environmentId, snapshot.value);
  }
  return snapshots;
}).pipe(Atom.withLabel("nitro:local-agent-watch-snapshots"));

function hasDisconnectedEnvironment(): boolean {
  const connected = new Set(appAtomRegistry.get(connectedEnvironmentIdsAtom));
  for (const environmentId of enabledEnvironmentIds(
    appAtomRegistry.get(environmentCatalog.catalogValueAtom),
  )) {
    if (!connected.has(environmentId)) return true;
  }
  return false;
}

function startWatching(): () => void {
  setAndroidLocalUpdatesEnabled(true);
  let state = INITIAL_LOCAL_ACTIVITY_WATCH_STATE;
  let lastPayload = EMPTY_PAYLOAD;
  let lastSignature = localActivityPayloadSignature(EMPTY_PAYLOAD);
  let lastCoveredByPush = false;
  let lastPostedAt = 0;
  let scheduled = false;
  let foregroundTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const process = () => {
    scheduled = false;
    clearTimeout(foregroundTimer);
    foregroundTimer = undefined;
    if (disposed) return;
    // Environments that publish through T3 Connect already reach this device by push.
    const coveredByPush = appAtomRegistry.get(pushRegistrationAtom).status === "registered";
    const configs = appAtomRegistry.get(environmentServerConfigsAtom);
    const rowsByEnvironment = new Map<EnvironmentId, ReadonlyArray<LocalActivityRow>>();
    for (const [environmentId, snapshot] of appAtomRegistry.get(shellSnapshotsAtom)) {
      const config = configs.get(environmentId);
      if (coveredByPush && config?.environment.capabilities.agentActivityPublishing === true) {
        continue;
      }
      rowsByEnvironment.set(
        environmentId,
        collectLocalActivityRows(
          environmentId,
          snapshot.projects,
          snapshot.threads,
          config ? threadModelResolverFor(config) : undefined,
        ),
      );
    }
    const now = Date.now();
    const next = advanceLocalActivityWatch(state, rowsByEnvironment, now, m);
    state = next.state;
    const alertsEnabled = appAtomRegistry.get(preferencesAtom).backgroundWatchAlerts === true;
    const alerts = alertsEnabled ? next.alerts : [];
    const cardRows = alertsEnabled
      ? next.rows
      : next.rows.filter((row) => row.terminalAt === undefined);
    const payload = buildLocalActivityPayload(cardRows, next.activeCount, m);
    const signature = localActivityPayloadSignature(payload);
    const changed =
      signature !== lastSignature || (next.activeCount > 0 && now - lastPostedAt > REPOST_AFTER_MS);
    if (alerts.length === 0) {
      if (!changed) return;
      const routine =
        currentAppState() === "background" &&
        coveredByPush === lastCoveredByPush &&
        now - lastPostedAt < MIN_BACKGROUND_NON_ALERT_UPDATE_MS &&
        isRoutineLocalActivityChange(lastPayload, payload);
      if (routine) return;
      showAndroidLocalActivity(payload);
    } else {
      for (const alert of alerts) {
        showAndroidLocalActivity({
          ...payload,
          alert_id: alert.id,
          alert_group: alert.group,
          alert_title: alert.title,
          alert_body: alert.body,
          alert_path: alert.path,
        });
      }
    }
    lastPayload = payload;
    lastSignature = signature;
    lastCoveredByPush = coveredByPush;
    lastPostedAt = now;
  };

  const schedule = () => {
    if (scheduled || disposed) return;
    scheduled = true;
    if (currentAppState() === "active") {
      foregroundTimer = setTimeout(process, FOREGROUND_PROCESS_DELAY_MS);
    } else {
      queueMicrotask(process);
    }
  };

  const flush = () => {
    if (foregroundTimer === undefined) return;
    clearTimeout(foregroundTimer);
    foregroundTimer = undefined;
    queueMicrotask(process);
  };

  let lastAlertsEnabled = appAtomRegistry.get(preferencesAtom).backgroundWatchAlerts === true;
  backgroundWatch.start({ shouldNudge: hasDisconnectedEnvironment });
  const unsubscribes = [
    appAtomRegistry.subscribe(shellSnapshotsAtom, schedule),
    appAtomRegistry.subscribe(environmentServerConfigsAtom, schedule),
    appAtomRegistry.subscribe(pushRegistrationAtom, schedule),
    appAtomRegistry.subscribe(preferencesAtom, (preferences) => {
      const nextAlertsEnabled = preferences.backgroundWatchAlerts === true;
      if (nextAlertsEnabled === lastAlertsEnabled) return;
      lastAlertsEnabled = nextAlertsEnabled;
      schedule();
    }),
    onAppStateChange((appState) => {
      if (appState !== "active") flush();
    }),
  ];
  schedule();

  return () => {
    disposed = true;
    clearTimeout(foregroundTimer);
    for (const unsubscribe of unsubscribes) unsubscribe();
    backgroundWatch.stop();
    setAndroidLocalUpdatesEnabled(false);
  };
}

/** Runs only while the "Background updates" preference is on. */
export function installLocalAgentWatch(): () => void {
  if (!backgroundWatch.supported) return () => {};
  let stopWatching: (() => void) | null = null;
  const unsubscribe = appAtomRegistry.subscribe(
    preferencesAtom,
    (preferences) => {
      const enabled = preferences.backgroundWatchEnabled === true;
      if (enabled && stopWatching === null) {
        stopWatching = startWatching();
      } else if (!enabled && stopWatching !== null) {
        stopWatching();
        stopWatching = null;
      }
    },
    { immediate: true },
  );
  return () => {
    unsubscribe();
    stopWatching?.();
    stopWatching = null;
  };
}
