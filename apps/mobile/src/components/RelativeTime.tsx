import { useMessages } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { msUntilRelativeTimeChange, relativeTime } from "../lib/time";

// The React Compiler caches inline relativeTime calls on the timestamp alone.
export function RelativeTime(props: { timestamp: string }) {
  const messages = useMessages();
  const subscribe = (onChange: () => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = undefined;
      if (AppState.currentState !== "active") return;
      const delayMs = msUntilRelativeTimeChange(props.timestamp);
      if (delayMs === null) return;
      timer = setTimeout(() => {
        onChange();
        schedule();
      }, delayMs);
    };
    schedule();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") onChange();
      schedule();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  };
  const getSnapshot = () => relativeTime(props.timestamp, Date.now(), messages);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
