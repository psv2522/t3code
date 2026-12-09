import {
  createClientSettingsSyncer,
  type LocalClientSettings,
} from "@t3tools/client-runtime/state/client-settings-sync";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect } from "react";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "./atom-registry";
import {
  mobilePreferencesAtom,
  mobilePreferencesLoadedSuccessfullyAtom,
  mobilePreferencesSavingAtom,
  saveMobilePreferences,
} from "./preferences";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";
import {
  adoptMobileSettingsEntries,
  MOBILE_SYNCED_SETTING_DEFAULTS,
  mobileSyncedSettingValues,
} from "./settings-sync.logic";

const localAtom = Atom.make((get): LocalClientSettings => {
  const preferences = get(mobilePreferencesAtom);
  if (
    !get(mobilePreferencesLoadedSuccessfullyAtom) ||
    !AsyncResult.isSuccess(preferences) ||
    preferences.value.settingsSyncEnabled !== true
  )
    return { status: "disabled" };
  if (get(mobilePreferencesSavingAtom) || preferences.waiting) return { status: "loading" };
  return {
    status: "ready",
    values: mobileSyncedSettingValues(preferences.value),
    timestamps: preferences.value.settingsSyncTimestamps ?? {},
  };
}).pipe(Atom.withLabel("mobile:settings-sync:local"));

const targetsAtom = Atom.make((get) =>
  [...get(environmentCatalog.catalogValueAtom).entries.keys()].flatMap((environmentId) => {
    const connection = Option.getOrNull(
      AsyncResult.value(get(environmentCatalog.stateAtom(environmentId))),
    );
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    return connection?.phase === "connected" && settings?.syncedClientSettings !== undefined
      ? [
          {
            environmentId,
            generation: connection.generation,
            settings: settings.syncedClientSettings,
            writable: sessionHasScope(
              get(environmentSession.sessionStateAtom(environmentId)),
              AuthSettingsWriteScope,
            ),
          },
        ]
      : [];
  }),
).pipe(Atom.withLabel("mobile:settings-sync:targets"));

function startSettingsSync(): () => void {
  const syncer = createClientSettingsSyncer<EnvironmentId>({
    defaults: MOBILE_SYNCED_SETTING_DEFAULTS,
    readLocal: () => appAtomRegistry.get(localAtom),
    adoptLocal: async (entries) => {
      const result = await runAtomCommand(
        appAtomRegistry,
        saveMobilePreferences,
        { transform: (current) => adoptMobileSettingsEntries(current, entries) },
        { reportFailure: false },
      );
      if (result._tag !== "Success") throw new Error("Saving synced settings failed");
    },
    push: async (environmentId, syncedClientSettings, signal) =>
      (
        await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.updateSettings,
          { environmentId, input: { patch: { syncedClientSettings } } },
          { reportFailure: false, signal },
        )
      )._tag === "Success",
  });
  const unsubscribes = [
    appAtomRegistry.subscribe(localAtom, syncer.onLocalChange),
    appAtomRegistry.subscribe(targetsAtom, syncer.onTargetsChange, { immediate: true }),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
    syncer.dispose();
  };
}

export function SettingsSyncCoordinator() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- replicates persisted preferences to connected servers and adopts their newer values
  useEffect(startSettingsSync, []);
  return null;
}
