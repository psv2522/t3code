/* oxlint-disable t3code/no-untranslated-copy -- p2code is the owner's English-only build */
import {
  createP2codeUpdater,
  describeP2codeUpdate,
  makeP2codeUpdateCall,
  resolveP2codeCheck,
  type P2codeStartOptions,
} from "@t3tools/client-runtime/p2codeUpdate";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isP2codeUpdateRunning } from "@t3tools/contracts/p2codeUpdate";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { chooseOption } from "../../ui/uikit.ts";
import { ActionRow, TextBlock } from "./controls.tsx";

function useP2codeUpdater(environmentId: EnvironmentId, enabled: boolean) {
  const updater = useMemo(
    () =>
      createP2codeUpdater({
        call: makeP2codeUpdateCall(appAtomRegistry, serverEnvironment.p2codeUpdate, environmentId),
        active: false,
      }),
    [environmentId],
  );
  useEffect(() => {
    if (!enabled) return;
    updater.setActive(currentAppState() === "active");
    const unsubscribe = onAppStateChange((state) => updater.setActive(state === "active"));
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
    const summary = outcome.changes.join(" and ");
    void chooseOption(
      `Update ${label}? ${summary}. It syncs, builds and installs on that machine. T3 Code restarts and reconnects.`,
      [
        { title: "Update", selected: false },
        { title: "Update and build Android", selected: false },
      ],
    ).then((index) => {
      if (index === 0) startUpdate();
      else if (index === 1) startUpdate({ android: true });
    });
  }

  const failure = error ?? (progress?.phase === "failed" ? statusText : null);
  const detail = running
    ? statusText
    : outcome?.kind === "available"
      ? outcome.changes.join(" and ")
      : outcome?.kind === "up-to-date"
        ? "You are up to date."
        : outcome?.kind === "dirty"
          ? "Commit the changes in the p2code repo on that machine first."
          : progress?.phase === "done" && progress.message
            ? progress.message
            : "Updates come from the p2code repo on that machine.";

  return (
    <GroupedSection title="T3 Code">
      <TextBlock title={version ? `Version ${version}` : "p2code build"} lines={[detail]} />
      {failure ? <TextBlock lines={[failure]} tone="danger" /> : null}
      <ActionRow
        icon="arrow.clockwise"
        title="Check for updates"
        busyTitle="Checking…"
        busy={checking}
        disabled={disabled}
        onPress={check}
      />
      {outcome?.kind === "available" ? (
        <ActionRow
          icon="arrow.up.circle"
          title="Update now"
          busyTitle={statusText ?? "Updating…"}
          busy={running}
          disabled={disabled}
          onPress={requestUpdate}
        />
      ) : null}
    </GroupedSection>
  );
}
