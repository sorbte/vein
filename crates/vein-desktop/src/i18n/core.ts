import common from "./en/common.ts";
import settings from "./en/settings.ts";
import app from "./en/app.ts";
import editor from "./en/editor.ts";
import editorTools from "./en/editor-tools.ts";
import overview from "./en/overview.ts";
import graph from "./en/graph.ts";

/** Canonical interface-language identifiers persisted in runtime settings. */
export type Locale = "zh-CN" | "en";
export const DEFAULT_LOCALE: Locale = "zh-CN";
export const LOCALE_STORAGE_KEY = "vein.desktop.language";

type Dictionary = Record<string, string>;
type TranslationParams = Record<string, string | number | undefined | null>;

// English catalogs are split by area so independent changes stay reviewable.
// Source (Simplified Chinese) strings are the stable keys; missing keys fall
// back to the source so a partial translation never shows a blank label.
const dictionaries: Dictionary = {
  ...common,
  ...settings,
  ...app,
  ...editor,
  ...editorTools,
  ...overview,
  ...graph,
};

const listeners = new Set<() => void>();
let currentLocale: Locale = DEFAULT_LOCALE;

export function normalizeLocale(value: unknown): Locale {
  if (typeof value !== "string") return DEFAULT_LOCALE;
  const normalized = value.trim().toLowerCase();
  if (normalized === "en" || normalized.startsWith("en-")) return "en";
  return DEFAULT_LOCALE;
}

export function getLocale(): Locale {
  return currentLocale;
}

export function localeFromStorage(): Locale {
  try {
    return normalizeLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return DEFAULT_LOCALE;
  }
}

function applyDocumentLanguage(locale: Locale): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale;
  document.documentElement.dataset.locale = locale;
}

/** Apply a locale without writing storage/subscribers (boot path). */
export function initLocale(locale: Locale, persist = false): void {
  currentLocale = normalizeLocale(locale);
  applyDocumentLanguage(currentLocale);
  if (persist) {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, currentLocale);
    } catch {
      // Storage can be unavailable in hardened webviews; runtime settings
      // remain the source of truth, and the mirror is only a startup hint.
    }
  }
}

export function setLocale(value: Locale | string): Locale {
  const next = normalizeLocale(value);
  if (next === currentLocale) return next;
  currentLocale = next;
  initLocale(next, true);
  for (const listener of listeners) listener();
  return next;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(params, key) && params[key] != null
      ? String(params[key])
      : match,
  );
}

/**
 * Translate a user-facing source string into the active interface language.
 * `{name}` placeholders are replaced from `params` in both languages.
 * An optional `context` disambiguates identical source strings with different
 * meanings (for example the editor's block quote vs. a backlink reference);
 * catalogs store scoped entries under the `context::source` key.
 */
export function t(
  source: string,
  params?: TranslationParams,
  context?: string,
): string {
  const scoped = context ? `${context}::${source}` : "";
  const template =
    currentLocale === "en"
      ? scoped && Object.prototype.hasOwnProperty.call(dictionaries, scoped)
        ? dictionaries[scoped]
        : Object.prototype.hasOwnProperty.call(dictionaries, source)
          ? dictionaries[source]
          : source
      : source;
  return interpolate(template, params);
}

/** Whether the active locale has an explicit catalog entry for `source`. */
export function hasTranslation(source: string): boolean {
  return currentLocale !== "en" || Object.prototype.hasOwnProperty.call(dictionaries, source);
}

/** Test-only access to the merged English catalog. */
export function englishCatalog(): Readonly<Dictionary> {
  return dictionaries;
}
