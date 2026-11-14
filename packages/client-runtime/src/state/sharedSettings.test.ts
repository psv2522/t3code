import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { supportsClientSettingsSync } from "./sharedSettings.ts";

describe("supportsClientSettingsSync", () => {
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
});
