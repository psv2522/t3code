import { initializeGT } from "gt-react";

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
  const module = await loadCatalog(locale);
  if (module === undefined) throw new Error(`No translation catalog for locale "${locale}".`);
  return module.default;
}

/** Sets up GT's singletons. `<I18nProvider>` names the locale and GT loads its catalog. */
export function initializeI18n(): void {
  initializeGT({
    defaultLocale: DEFAULT_LOCALE,
    locales: [...SUPPORTED_LOCALES],
    loadTranslations,
  });
}
