import type { NetworkPath } from "app-t3platform";

import { t3Platform } from "./native.ts";
import { markPerf } from "./startupTrace.ts";

// T3Platform takes one native listener per signal; these fan each out to every subscriber.

type Listener<A> = (value: A) => void;

const appStateListeners = new Set<Listener<string>>();
const networkPathListeners = new Set<Listener<NetworkPath>>();

export function currentAppState(): string {
  return t3Platform().getAppState();
}

export function lastBackgroundDurationMs(): number | undefined {
  return t3Platform().getLastBackgroundDurationMs();
}

export function currentNetworkPath(): NetworkPath {
  return t3Platform().getNetworkPath();
}

/** Calls `listener` with each new app state (`active`, `inactive`, `background`). */
export function onAppStateChange(listener: Listener<string>): () => void {
  if (appStateListeners.size === 0) {
    t3Platform().setAppStateListener((state) => {
      // Once per change, however many subscribers there are.
      if (state !== "inactive") markPerf(`app:${state}`);
      // Refreshing an atom can synchronously replace its listener during dispatch.
      const snapshot = [...appStateListeners];
      for (const each of snapshot) {
        if (appStateListeners.has(each)) each(state);
      }
    });
  }
  appStateListeners.add(listener);
  return () => {
    appStateListeners.delete(listener);
    if (appStateListeners.size === 0) t3Platform().setAppStateListener(undefined);
  };
}

// Lets the first frames after a return draw before work the screen does not wait on.
const DEFERRED_ACTIVE_DELAY_MS = 400;

/** Like onAppStateChange("active"), but runs after the return settles, and not if the app leaves first. */
export function onAppActiveDeferred(listener: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = onAppStateChange((state) => {
    clearTimeout(timer);
    timer = state === "active" ? setTimeout(listener, DEFERRED_ACTIVE_DELAY_MS) : undefined;
  });
  return () => {
    clearTimeout(timer);
    stop();
  };
}

/** Calls `listener` with each network path change, including moves between interfaces. */
export function onNetworkPathChange(listener: Listener<NetworkPath>): () => void {
  if (networkPathListeners.size === 0) {
    t3Platform().setNetworkPathListener((path) => {
      for (const each of networkPathListeners) each(path);
    });
  }
  networkPathListeners.add(listener);
  return () => {
    networkPathListeners.delete(listener);
    if (networkPathListeners.size === 0) t3Platform().setNetworkPathListener(undefined);
  };
}
