import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const { addLocaleFilter } = require("./withAndroidLocaleFilter.cjs") as {
  addLocaleFilter: (contents: string) => string;
};

const GRADLE = `android {
    defaultConfig {
        applicationId 'com.example'
    }
}
`;

describe("withAndroidLocaleFilter", () => {
  it("keeps only the app's languages, without regions", () => {
    const next = addLocaleFilter(GRADLE);
    expect(next).toContain(
      'resourceConfigurations += ["en", "es", "zh", "pt", "fr", "de", "ja", "ko", "pl", "ru", "sv"]',
    );
    expect(next.indexOf("resourceConfigurations")).toBeLessThan(next.indexOf("applicationId"));
  });

  it("is idempotent", () => {
    const once = addLocaleFilter(GRADLE);
    expect(addLocaleFilter(once)).toBe(once);
  });

  it("fails loudly when the template changes", () => {
    expect(() => addLocaleFilter("android {}")).toThrow(/defaultConfig/);
  });
});
