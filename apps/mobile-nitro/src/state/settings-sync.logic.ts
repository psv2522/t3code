import {
  adoptClientSettingsEntries,
  stampClientSettingsChanges,
  SYNCED_CLIENT_SETTING_KEYS,
  type SyncedClientSettingValues,
} from "@t3tools/client-runtime/state/client-settings-sync";
import type { SyncedClientSettings } from "@t3tools/contracts/settings";

import { DEFAULT_PREFERENCES, type Preferences } from "./preferences.logic.ts";

const mapping = {
  toolCallVisibility: {
    read: (preferences) => preferences.toolCallVisibility,
    write: (value) => ({ toolCallVisibility: value }),
  },
  showHighestReasoningEfforts: {
    read: (preferences) => preferences.showHighestReasoningEfforts,
    write: (value) => ({ showHighestReasoningEfforts: value }),
  },
  followUpBehavior: {
    read: (preferences) => preferences.followUpBehavior,
    write: (value) => ({ followUpBehavior: value }),
  },
  language: {
    read: (preferences) => preferences.language,
    write: (value) => ({ language: value }),
  },
  mathRenderingEnabled: {
    read: (preferences) => preferences.mathRenderingEnabled,
    write: (value) => ({ mathRenderingEnabled: value }),
  },
  sidebarWorkingShelfEnabled: {
    read: (preferences) => preferences.workingShelfEnabled,
    write: (value) => ({ workingShelfEnabled: value }),
  },
  sidebarProjectGroupingMode: {
    read: (preferences) => preferences.projectGroupingMode,
    write: (value) => ({ projectGroupingMode: value }),
  },
} satisfies {
  [K in keyof SyncedClientSettingValues]: {
    read: (preferences: Preferences) => SyncedClientSettingValues[K];
    write: (value: SyncedClientSettingValues[K]) => Partial<Preferences>;
  };
};

export function nitroSyncedSettingValues(preferences: Preferences): SyncedClientSettingValues {
  return Object.fromEntries(
    SYNCED_CLIENT_SETTING_KEYS.map((key) => [key, mapping[key].read(preferences)]),
  ) as SyncedClientSettingValues;
}

export const NITRO_SYNCED_SETTING_DEFAULTS = nitroSyncedSettingValues(DEFAULT_PREFERENCES);

export function stampPreferencesPatch(
  current: Preferences,
  patch: Partial<Preferences>,
  now: number,
): Preferences {
  const next = { ...current, ...patch };
  return patch.settingsSyncTimestamps !== undefined
    ? next
    : {
        ...next,
        settingsSyncTimestamps: stampClientSettingsChanges(
          nitroSyncedSettingValues(current),
          nitroSyncedSettingValues(next),
          current.settingsSyncTimestamps,
          now,
        ),
      };
}

export function adoptNitroSettingsEntries(
  current: Preferences,
  entries: SyncedClientSettings,
): Partial<Preferences> {
  const adopted = adoptClientSettingsEntries(
    nitroSyncedSettingValues(current),
    current.settingsSyncTimestamps,
    entries,
  );
  const patch: Partial<Preferences> = { settingsSyncTimestamps: adopted.timestamps };
  const write = <K extends keyof SyncedClientSettingValues>(
    key: K,
    value: SyncedClientSettingValues[K],
  ) =>
    Object.assign(
      patch,
      (mapping[key].write as (value: SyncedClientSettingValues[K]) => Partial<Preferences>)(value),
    );
  for (const key of SYNCED_CLIENT_SETTING_KEYS) {
    const value = adopted.values[key];
    if (value !== undefined) write(key, value);
  }
  return patch;
}
