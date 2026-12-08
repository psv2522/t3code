import { useIsFocused } from "@react-navigation/native";
import { secondTick } from "@t3tools/client-runtime/clock";
import { createContext, use, useSyncExternalStore } from "react";

import { useAppActive } from "../../lib/appState";
import { usePaneRole } from "../../components/ui/Pane";

const subscribeNever = () => () => undefined;

/** False under a pane that stays mounted while hidden, such as a collapsed sidebar. */
export const SecondClockVisibleContext = createContext(true);

/**
 * Retained routes stay mounted when hidden, so an ungated tick would keep
 * re-rendering them. Every visible label shares one module-level tick.
 */
export function useVisibleSecondClock(
  enabled: boolean,
  select?: (nowMs: number) => number,
): number {
  const focused = useIsFocused();
  // The sidebar's route stays unfocused under the page beside it.
  const inSidebar = usePaneRole() === "sidebar";
  const appActive = useAppActive();
  const paneVisible = use(SecondClockVisibleContext);
  const ticking = enabled && paneVisible && (focused || inSidebar) && appActive;
  const readSnapshot = () => {
    const nowMs = secondTick.getSnapshot();
    return select ? select(nowMs) : nowMs;
  };
  // While paused the snapshot still reads the shared tick, so resuming shows
  // the current second rather than the one the clock stopped on.
  return useSyncExternalStore(
    ticking ? secondTick.subscribe : subscribeNever,
    readSnapshot,
    readSnapshot,
  );
}
