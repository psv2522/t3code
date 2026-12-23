import { useAtomValue } from "@effect/atom-react";
import { supportsClientSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  savePreferences,
} from "../../state/preferences.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ToggleRow } from "./controls.tsx";

export function SettingsSyncSection() {
  const m = useMessages();
  const preferences = useAtomValue(preferencesAtom);
  const loaded = useAtomValue(preferencesLoadedAtom);
  const environments = [...useAtomValue(environmentPresentations.presentationsAtom).values()];
  const enabled = preferences.settingsSyncEnabled;
  const description = m(
    msg(
      "Sync tool call visibility, highest reasoning levels, follow-up behavior, language, math rendering, the working section, and project grouping. The newest change wins.",
    ),
  );
  return (
    <GroupedSection title={m(msg("Settings sync"))}>
      <ToggleRow
        title={m(msg("Sync settings across devices"))}
        description={
          enabled && !environments.some(supportsClientSettingsSync)
            ? `${description} ${m(msg("No connected environment supports settings sync."))}`
            : description
        }
        value={enabled}
        disabled={!loaded}
        onChange={(settingsSyncEnabled) => void savePreferences({ settingsSyncEnabled })}
      />
    </GroupedSection>
  );
}
