import {
  createClientSettingsSyncer,
  type LocalClientSettings,
} from "@t3tools/client-runtime/state/client-settings-sync";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { environmentCatalog } from "./environmentCatalog.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  preferencesSavingAtom,
  savePreferences,
} from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import { environmentSession, serverEnvironment, sessionHasScope } from "./server.ts";
import {
  adoptNitroSettingsEntries,
  NITRO_SYNCED_SETTING_DEFAULTS,
  nitroSyncedSettingValues,
} from "./settings-sync.logic.ts";

const localAtom = Atom.make((get): LocalClientSettings => {
  const preferences = get(preferencesAtom);
  if (!get(preferencesLoadedAtom) || !preferences.settingsSyncEnabled) {
    return { status: "disabled" };
  }
  if (get(preferencesSavingAtom)) return { status: "loading" };
  return {
    status: "ready",
    values: nitroSyncedSettingValues(preferences),
    timestamps: preferences.settingsSyncTimestamps,
  };
}).pipe(Atom.withLabel("nitro:settings-sync:local"));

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
).pipe(Atom.withLabel("nitro:settings-sync:targets"));

function startSettingsSync(): () => void {
  const syncer = createClientSettingsSyncer<EnvironmentId>({
    defaults: NITRO_SYNCED_SETTING_DEFAULTS,
    readLocal: () => appAtomRegistry.get(localAtom),
    adoptLocal: async (entries) => {
      await savePreferences((current) => adoptNitroSettingsEntries(current, entries));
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
  useEffect(startSettingsSync, []);
  return null;
}
