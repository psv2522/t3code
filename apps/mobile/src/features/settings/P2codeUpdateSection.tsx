/* oxlint-disable t3code/no-untranslated-copy -- p2code is the owner's English-only build */
import {
  createP2codeUpdater,
  describeP2codeUpdate,
  makeP2codeUpdateCall,
  resolveP2codeCheck,
  type P2codeStartOptions,
} from "@t3tools/client-runtime/p2codeUpdate";
import { isP2codeUpdateRunning, type EnvironmentId } from "@t3tools/contracts";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { isAppActive, subscribeAppState } from "../../lib/appState";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "./components/SettingsSection";

function useP2codeUpdater(environmentId: EnvironmentId, enabled: boolean) {
  const updater = useMemo(
    () =>
      createP2codeUpdater({
        call: makeP2codeUpdateCall(appAtomRegistry, serverEnvironment.p2codeUpdate, environmentId),
        active: false,
      }),
    [environmentId],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows a server-side job while the screen and app are active
  useEffect(() => {
    if (!enabled) return;
    updater.setActive(isAppActive());
    const unsubscribe = subscribeAppState(() => updater.setActive(isAppActive()));
    return () => {
      unsubscribe();
      updater.setActive(false);
    };
  }, [updater, enabled]);
  return { updater, snapshot: useSyncExternalStore(updater.subscribe, updater.getSnapshot) };
}

export function P2codeUpdateSection({
  environmentId,
  label,
  version,
  connected,
  allowed,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly version: string | undefined;
  readonly connected: boolean;
  readonly allowed: boolean;
}) {
  const { updater, snapshot } = useP2codeUpdater(environmentId, connected && allowed);
  const { progress, checked, checking } = snapshot;
  const [error, setError] = useState<string | null>(null);

  const running = progress !== null && isP2codeUpdateRunning(progress.phase);
  const outcome = checked === null ? null : resolveP2codeCheck(checked);
  const statusText = progress === null ? null : describeP2codeUpdate(progress);
  const disabled = !connected || !allowed || checking || running;

  function check() {
    if (disabled) return;
    setError(null);
    updater.check().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "The update check failed.");
    });
  }

  function startUpdate(options?: P2codeStartOptions) {
    setError(null);
    updater.start(options).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "The update could not start.");
    });
  }

  function requestUpdate() {
    if (disabled || outcome?.kind !== "available") return;
    Dialog.alert(
      `Update ${label}?`,
      `${outcome.changes.map((change) => `• ${change}`).join("\n")}\n\nIt syncs, builds and installs on that machine. T3 Code restarts and reconnects. Running threads may be interrupted. Update and build Android also builds the phone APK afterwards.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Update", onPress: () => startUpdate() },
        { text: "Update and build Android", onPress: () => startUpdate({ android: true }) },
      ],
    );
  }

  const failure = error ?? (progress?.phase === "failed" ? statusText : null);

  return (
    <SettingsSection title="T3 Code">
      <View className="gap-1 p-4">
        <Text className="text-base text-foreground">
          {version ? `Version ${version}` : "p2code build"}
        </Text>
        <Text className="text-sm text-foreground-muted">
          {running
            ? statusText
            : outcome?.kind === "available"
              ? outcome.changes.join(" and ")
              : outcome?.kind === "up-to-date"
                ? "You are up to date."
                : outcome?.kind === "dirty"
                  ? "Commit the changes in the p2code repo on that machine first."
                  : progress?.phase === "done" && progress.message
                    ? progress.message
                    : "Updates come from the p2code repo on that machine."}
        </Text>
        {failure ? (
          <Text selectable accessibilityRole="alert" className="text-sm text-danger-foreground">
            {failure}
          </Text>
        ) : null}
      </View>
      <SettingsActionRow
        icon="arrow.clockwise"
        label="Check for updates"
        disabled={disabled}
        loading={checking}
        onPress={check}
      />
      {outcome?.kind === "available" ? (
        <SettingsActionRow
          icon="arrow.up.circle"
          label="Update now"
          disabled={disabled}
          loading={running}
          onPress={requestUpdate}
        />
      ) : null}
    </SettingsSection>
  );
}
