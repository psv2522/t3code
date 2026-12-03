import { describe, expect, it } from "vite-plus/test";

import { loadTranslations } from "./initializeI18n";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

describe("loadTranslations", () => {
  it("loads a catalog for every supported language except the source one", async () => {
    for (const locale of SUPPORTED_LOCALES.filter((candidate) => candidate !== DEFAULT_LOCALE)) {
      expect(Object.keys((await loadTranslations(locale)) as object).length).toBeGreaterThan(0);
    }
  });

  it("returns no catalog for the source language and rejects unknown ones", async () => {
    expect(await loadTranslations(DEFAULT_LOCALE)).toEqual({});
    await expect(loadTranslations("xx")).rejects.toThrow("No translation catalog");
  });
});
