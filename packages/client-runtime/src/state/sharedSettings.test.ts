import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { filterSharedServerPatch, supportsClientSettingsSync } from "./sharedSettings.ts";

describe("filterSharedServerPatch", () => {
  it("requires an explicitly advertised client settings map on a connected environment", () => {
    expect(
      supportsClientSettingsSync({
        connection: { phase: "connected" },
        serverConfig: { settings: DEFAULT_SERVER_SETTINGS },
      }),
    ).toBe(false);
    expect(
      supportsClientSettingsSync({
        connection: { phase: "connected" },
        serverConfig: { settings: { ...DEFAULT_SERVER_SETTINGS, syncedClientSettings: {} } },
      }),
    ).toBe(true);
    expect(
      supportsClientSettingsSync({
        connection: { phase: "offline" },
        serverConfig: { settings: { ...DEFAULT_SERVER_SETTINGS, syncedClientSettings: {} } },
      }),
    ).toBe(false);
    expect(
      supportsClientSettingsSync({ connection: { phase: "connected" }, serverConfig: null }),
    ).toBe(false);
  });

  it.each(["missing", "disabled", "different-driver", "enabled"] as const)(
    "shares a custom model only when its target provider is enabled (%s)",
    (availability) => {
      const instanceId = ProviderInstanceId.make("codex_personal");
      const selection = {
        instanceId,
        model: "gpt-5.6-luna",
        options: [{ id: "reasoningEffort", value: "low" }],
      };
      const instance = {
        driver: ProviderDriverKind.make(
          availability === "different-driver" ? "claudeAgent" : "codex",
        ),
        enabled: availability !== "disabled",
        config: {},
      };
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: availability === "missing" ? {} : { [instanceId]: instance },
      };
      const patch = { sidebarAutoSettleAfterDays: 7, textGenerationModelSelection: selection };
      const sourceSettings = {
        ...settings,
        providerInstances: {
          [instanceId]: { ...instance, driver: ProviderDriverKind.make("codex"), enabled: true },
        },
      };
      expect(filterSharedServerPatch(patch, settings, sourceSettings)).toEqual(
        availability === "enabled" ? patch : { sidebarAutoSettleAfterDays: 7 },
      );
    },
  );
});
