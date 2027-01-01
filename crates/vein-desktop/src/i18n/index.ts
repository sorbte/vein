import { useSyncExternalStore } from "react";
import { getLocale, subscribeLocale, t } from "./core";

export * from "./core";

/** Subscribe React components to live language changes. */
export function useI18n(): { locale: ReturnType<typeof getLocale>; t: typeof t } {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  return { locale, t };
}
