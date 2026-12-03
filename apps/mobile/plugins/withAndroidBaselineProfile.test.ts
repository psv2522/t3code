import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const withAndroidBaselineProfile = require("./withAndroidBaselineProfile.cjs") as {
  (config: object): unknown;
  baselineProfileRules: (applicationId: string) => string;
};

describe("withAndroidBaselineProfile", () => {
  it("marks the app and its runtime libraries as startup code", () => {
    const rules = withAndroidBaselineProfile.baselineProfileRules("com.example.app");
    expect(rules).toContain("HSPLcom/example/app/**->**(**)**\n");
    expect(rules).toContain("Lcom/example/app/**;\n");
    expect(rules).toContain("HSPLcom/facebook/react/**->**(**)**\n");
    expect(rules).toContain("HSPLexpo/modules/**->**(**)**\n");
    expect(rules.endsWith("\n")).toBe(true);
  });

  it("writes the profile into the app module's main source set", async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-profile-"));
    try {
      const mod = (
        withAndroidBaselineProfile({ android: { package: "com.example.app" } }) as {
          mods: { android: { dangerous: (config: object) => Promise<unknown> } };
        }
      ).mods.android.dangerous;
      await mod({
        android: { package: "com.example.app" },
        modRequest: { platformProjectRoot: root },
      });
      expect(
        NodeFS.readFileSync(NodePath.join(root, "app/src/main/baseline-prof.txt"), "utf8"),
      ).toContain("Lcom/example/app/**;");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
