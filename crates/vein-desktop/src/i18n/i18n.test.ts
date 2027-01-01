// @ts-nocheck -- run directly with `node --test src/i18n/i18n.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  englishCatalog,
  getLocale,
  hasTranslation,
  initLocale,
  localeFromStorage,
  normalizeLocale,
  setLocale,
  subscribeLocale,
  t,
} from "./core.ts";

function installBrowserShims(initial = {}) {
  const store = new Map(Object.entries(initial));
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = {
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
    },
  };
  globalThis.document = { documentElement: { lang: "", dataset: {} } };
  return {
    store,
    restore: () => {
      globalThis.window = previousWindow;
      globalThis.document = previousDocument;
    },
  };
}

test("Simplified Chinese is the default and returns source copy verbatim", () => {
  const shims = installBrowserShims();
  try {
    initLocale(DEFAULT_LOCALE);
    assert.equal(getLocale(), "zh-CN");
    assert.equal(t("设置"), "设置");
    assert.equal(t("界面语言已设为中文"), "界面语言已设为中文");
    assert.equal(t("共 {count} 篇笔记", { count: 3 }), "共 3 篇笔记");
    assert.equal(t("引用", undefined, "backlink"), "引用");
    assert.equal(document.documentElement.lang, "zh-CN");
    assert.equal(document.documentElement.dataset.locale, "zh-CN");
  } finally {
    shims.restore();
  }
});

test("English translates catalogs, interpolates placeholders and falls back when missing", () => {
  const shims = installBrowserShims();
  try {
    setLocale("en");
    assert.equal(getLocale(), "en");
    assert.equal(t("设置"), "Settings");
    assert.equal(t("保存"), "Save");
    assert.equal(t("界面语言"), "Interface language");
    assert.equal(t("界面语言已设为 English"), "Interface language set to English");
    assert.equal(t("界面语言未保存，已恢复：{error}", { error: "disk full" }), "Could not save interface language; restored previous language: disk full");
    assert.equal(t("引用"), "Quote");
    assert.equal(t("引用", undefined, "backlink"), "Reference");
    assert.equal(t("引用", undefined, "missing-context"), "Quote");
    assert.equal(t("小时"), "Hours");
    assert.equal(t("小时", undefined, "cron"), "hour");
    assert.equal(t("日期", undefined, "cron"), "day-of-month");
    assert.equal(t("This string has no catalog entry"), "This string has no catalog entry");
    assert.equal(hasTranslation("设置"), true);
    assert.equal(hasTranslation("This string has no catalog entry"), false);
    assert.equal(document.documentElement.lang, "en");
    assert.equal(window.localStorage.getItem(LOCALE_STORAGE_KEY), "en");
  } finally {
    setLocale("zh-CN");
    shims.restore();
  }
});

test("locale normalization, storage mirror and subscriptions are deterministic", () => {
  const shims = installBrowserShims({ [LOCALE_STORAGE_KEY]: "en-US" });
  try {
    assert.equal(normalizeLocale("EN"), "en");
    assert.equal(normalizeLocale("en-GB"), "en");
    assert.equal(normalizeLocale("zh-CN"), "zh-CN");
    assert.equal(normalizeLocale("fr"), "zh-CN");
    assert.equal(normalizeLocale(undefined), "zh-CN");
    assert.equal(localeFromStorage(), "en");

    initLocale("zh-CN");
    let notifications = 0;
    const unsubscribe = subscribeLocale(() => {
      notifications += 1;
    });
    setLocale("zh-CN");
    assert.equal(notifications, 0, "same locale does not notify");
    setLocale("en");
    assert.equal(notifications, 1);
    unsubscribe();
    setLocale("zh-CN");
    assert.equal(notifications, 1, "unsubscribed listeners are not called");
  } finally {
    setLocale("zh-CN");
    shims.restore();
  }
});

test("English catalog values are non-empty and preserve every placeholder", () => {
  const catalog = englishCatalog();
  const entries = Object.entries(catalog);
  assert.ok(entries.length > 0);
  for (const [source, target] of entries) {
    assert.equal(typeof target, "string", source);
    assert.ok(target.trim().length > 0, `empty translation for ${source}`);
    const placeholders = (value) => [...value.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]).sort();
    assert.deepEqual(
      placeholders(target),
      placeholders(source),
      `placeholder mismatch for ${source} -> ${target}`,
    );
  }
});
