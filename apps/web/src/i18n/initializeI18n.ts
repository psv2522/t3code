import { initializeGT } from "gt-react";

import { loadOptionalChunk } from "../lib/chunkReloadGuard";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

// English is the source text, so it never loads a chunk. The catalog list is spelled out so the
// bundler emits one chunk per language and none for English.
async function loadCatalog(locale: string): Promise<{ default: unknown } | undefined> {
  switch (locale) {
    case "de":
      return import("./translations/de.json");
    case "es":
      return import("./translations/es.json");
    case "fr":
      return import("./translations/fr.json");
    case "ja":
      return import("./translations/ja.json");
    case "ko":
      return import("./translations/ko.json");
    case "pl":
      return import("./translations/pl.json");
    case "pt-BR":
      return import("./translations/pt-BR.json");
    case "ru":
      return import("./translations/ru.json");
    case "sv":
      return import("./translations/sv.json");
    case "zh":
      return import("./translations/zh.json");
    default:
      return undefined;
  }
}

export async function loadTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return {};
  const module = await loadOptionalChunk(() => loadCatalog(locale));
  if (module === undefined) throw new Error(`No translation catalog for locale "${locale}".`);
  return module.default;
}

initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [...SUPPORTED_LOCALES],
  loadTranslations,
});
