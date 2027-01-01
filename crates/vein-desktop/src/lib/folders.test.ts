// @ts-nocheck -- run directly with `node --test src/lib/folders.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_FOLDER_LABELS,
  DRAFT_FOLDER_ID,
  folderCreateErrorText,
  customFolderId,
  defaultTagForFolderId,
  folderDisplayName,
  folderForId,
  folderForMetadata,
  folderIdForLabel,
  folderIdForMetadata,
  folderInputProblem,
  folderNameProblem,
  foldersForMetadata,
  foldersForVault,
  foldersFromBackendListing,
  isCoreStandardFolderLabel,
  knownFolderNames,
  legacyFolderIdForTags,
  sortFolderDescriptors,
} from "./folders.ts";
import { setLocale } from "../i18n/core.ts";

test("explicit folder wins over the legacy tag mapping", () => {
  assert.equal(folderIdForMetadata({ tags: ["设计原则"], folder: "Rust 异步" }), customFolderId("Rust 异步"));
  assert.equal(folderIdForMetadata({ tags: ["项目"], folder: "原则" }), "principles");
  assert.equal(folderIdForMetadata({ tags: ["设计原则"], folder: "" }), "principles");
  assert.equal(folderIdForMetadata({ tags: ["设计原则"], folder: "   " }), "principles");
  assert.equal(folderIdForMetadata({ tags: ["rust"], folder: null }), DRAFT_FOLDER_ID);
  assert.equal(folderForMetadata({ tags: [], folder: "项目" }).id, "projects");
  assert.equal(folderForMetadata({ tags: [], folder: "项目" }).label, "项目");
});

test("legacy tag mapping order matches the Rust core fallback", () => {
  assert.equal(legacyFolderIdForTags(["入门", "项目"]), "getting-started");
  assert.equal(legacyFolderIdForTags(["编辑器"]), "showcase");
  assert.equal(legacyFolderIdForTags(["全功能展示", "设计原则"]), "showcase");
  assert.equal(legacyFolderIdForTags(["设计原则", "项目"]), "principles");
  assert.equal(legacyFolderIdForTags(["工作方式"]), "craft");
  assert.equal(legacyFolderIdForTags(["项目", "工作方式"]), "craft");
  assert.equal(legacyFolderIdForTags(["项目", "记录"]), "projects");
  assert.equal(legacyFolderIdForTags(["记录"]), "projects");
  assert.equal(legacyFolderIdForTags(["rust", "async"]), DRAFT_FOLDER_ID);
  assert.equal(legacyFolderIdForTags([]), DRAFT_FOLDER_ID);
});

test("custom folder ids are encoded, reversible and safe for DOM ids", () => {
  const id = customFolderId("Rust 异步 / 并发");
  assert.ok(id.startsWith("folder:"));
  assert.ok(!/\s/.test(id));
  assert.deepEqual(folderForId(id), { id, label: "Rust 异步 / 并发" });
  assert.deepEqual(folderForId("projects"), { id: "projects", label: "项目" });
  assert.deepEqual(folderForId("missing-folder"), { id: "drafts", label: "草稿" });
});

test("new notes inherit the folder's tag or custom label", () => {
  assert.equal(defaultTagForFolderId("principles"), "设计原则");
  assert.equal(defaultTagForFolderId("craft"), "工作方式");
  assert.equal(defaultTagForFolderId("projects"), "项目");
  assert.equal(defaultTagForFolderId("getting-started"), "入门");
  assert.equal(defaultTagForFolderId("showcase"), "编辑器");
  assert.equal(defaultTagForFolderId("drafts"), "草稿");
  assert.equal(defaultTagForFolderId(customFolderId("Rust 异步")), "Rust 异步");
});

test("foldersForMetadata lists built-ins in canonical order then custom folders", () => {
  const folders = foldersForMetadata([
    { tags: ["rust"], folder: "Rust 异步" },
    { tags: [], folder: "草稿" },
    { tags: ["项目"], folder: "" },
    { tags: ["入门"], folder: "" },
    { tags: [], folder: "B 主题" },
    { tags: ["rust"], folder: "Rust 异步" },
  ]);
  assert.deepEqual(
    folders.map((folder) => folder.label),
    ["入门", "项目", "草稿", "B 主题", "Rust 异步"],
  );
  // Duplicate notes in the same folder produce a single entry.
  assert.equal(new Set(folders.map((folder) => folder.id)).size, folders.length);
});

test("empty metadata still maps to a drafts group", () => {
  assert.deepEqual(foldersForMetadata([]), []);
  assert.deepEqual(foldersForMetadata([{ tags: [] }]), [{ id: "drafts", label: "草稿" }]);
});

test("folderInputProblem mirrors the core write-side limits", () => {
  assert.equal(folderInputProblem(""), "");
  assert.equal(folderInputProblem("  Rust 异步  "), "");
  assert.ok(folderInputProblem("a/b").length > 0);
  assert.ok(folderInputProblem("a\\b").length > 0);
  assert.ok(folderInputProblem("line\nbreak").length > 0);
  assert.ok(folderInputProblem("长".repeat(61)).length > 0);
});

test("folderIdForLabel maps built-in labels to stable ids and custom labels to encoded ids", () => {
  assert.equal(folderIdForLabel("入门"), "getting-started");
  assert.equal(folderIdForLabel(" 全功能展示 "), "showcase");
  assert.equal(folderIdForLabel("原则"), "principles");
  assert.equal(folderIdForLabel("工作方式"), "craft");
  assert.equal(folderIdForLabel("项目"), "projects");
  assert.equal(folderIdForLabel("草稿"), DRAFT_FOLDER_ID);
  assert.equal(folderIdForLabel(" Rust 异步 "), customFolderId("Rust 异步"));
  assert.equal(folderIdForLabel(""), customFolderId(""));
});

test("backend listing conversion keeps empty custom folders and core built-ins", () => {
  const folders = foldersFromBackendListing([
    { name: "原则", noteCount: 0, builtIn: true },
    { name: "工作方式", noteCount: 0, builtIn: true },
    { name: "项目", noteCount: 2, builtIn: true },
    { name: "草稿", noteCount: 1, builtIn: true },
    { name: "读书笔记", noteCount: 0, builtIn: false },
    { name: "Rust 异步", noteCount: 3, builtIn: false },
    { name: "读书笔记", noteCount: 0, builtIn: false },
    { name: "  ", noteCount: 0, builtIn: false },
  ]);
  assert.deepEqual(
    folders.map((folder) => folder.label),
    ["原则", "工作方式", "项目", "草稿", "读书笔记", "Rust 异步"],
  );
  const reading = folders.find((folder) => folder.label === "读书笔记");
  assert.equal(reading?.id, customFolderId("读书笔记"));
  assert.equal(reading?.noteCount, 0);
  assert.equal(reading?.builtIn, false);
  assert.equal(folders[0].builtIn, true);
  assert.equal(folders[0].noteCount, 0);
});

test("foldersForVault merges derived folders with the backend listing", () => {
  const merged = foldersForVault(
    [
      { tags: ["入门"], folder: "" },
      { tags: ["编辑器"], folder: "" },
      { tags: ["设计原则"], folder: "" },
      { tags: ["rust"], folder: "Rust 异步" },
    ],
    [
      { name: "原则", noteCount: 1, builtIn: true },
      { name: "工作方式", noteCount: 0, builtIn: true },
      { name: "项目", noteCount: 0, builtIn: true },
      { name: "草稿", noteCount: 0, builtIn: true },
      { name: "读书笔记", noteCount: 0, builtIn: false },
      { name: "Rust 异步", noteCount: 1, builtIn: false },
      { name: "B 主题", noteCount: 0, builtIn: false },
    ],
  );
  assert.deepEqual(
    merged.map((folder) => folder.label),
    ["入门", "全功能展示", "原则", "工作方式", "项目", "草稿", "读书笔记", "B 主题", "Rust 异步"],
  );
  // Single entry per folder id, even when both sources mention it.
  assert.equal(new Set(merged.map((folder) => folder.id)).size, merged.length);
  const principles = merged.find((folder) => folder.id === "principles");
  assert.equal(principles?.builtIn, true);
  assert.equal(principles?.noteCount, 1);
  const welcome = merged.find((folder) => folder.id === "getting-started");
  assert.equal(welcome?.label, "入门");
  const showcase = merged.find((folder) => folder.id === "showcase");
  assert.equal(showcase?.label, "全功能展示");
});

test("foldersForVault keeps persisted empty custom folders with no metadata", () => {
  const merged = foldersForVault([], [
    { name: "原则", noteCount: 0, builtIn: true },
    { name: "读书笔记", noteCount: 0, builtIn: false },
  ]);
  assert.deepEqual(
    merged.map((folder) => folder.label),
    ["原则", "读书笔记"],
  );
  // No backend listing keeps the legacy derived-only behavior.
  assert.deepEqual(foldersForVault([]), []);
});

test("sortFolderDescriptors keeps canonical built-in order then custom by label", () => {
  const sorted = sortFolderDescriptors([
    { id: customFolderId("B 主题"), label: "B 主题" },
    { id: DRAFT_FOLDER_ID, label: "草稿" },
    { id: "showcase", label: "全功能展示" },
    { id: customFolderId("A 主题"), label: "A 主题" },
    { id: "principles", label: "原则" },
    { id: "getting-started", label: "入门" },
    { id: "projects", label: "项目" },
    { id: "craft", label: "工作方式" },
  ]);
  assert.deepEqual(
    sorted.map((folder) => folder.label),
    ["入门", "全功能展示", "原则", "工作方式", "项目", "草稿", "A 主题", "B 主题"],
  );
});

test("folderNameProblem rejects empty, invalid and duplicate names like the core contract", () => {
  const existing = ["入门", "全功能展示", "原则", "工作方式", "项目", "草稿", "读书笔记"];
  assert.equal(folderNameProblem("", existing), "");
  assert.equal(folderNameProblem("   ", existing), "");
  assert.equal(folderNameProblem(" 新主题 ", existing), "");
  assert.match(folderNameProblem("读书笔记", existing), /已有同名文件夹「读书笔记」/);
  assert.match(folderNameProblem(" 项目 ", existing), /已有同名文件夹「项目」/);
  assert.match(folderNameProblem("a/b", existing), /不能包含/);
  assert.match(folderNameProblem("a\\b", existing), /不能包含/);
  assert.match(folderNameProblem("长".repeat(61), existing), /不能超过/);
  assert.equal(folderNameProblem("长".repeat(60), existing), "");
  // Duplicate check compares trimmed labels, not substring matches.
  assert.equal(folderNameProblem("读书", existing), "");
});

test("knownFolderNames always blocks every built-in label even when not visible", () => {
  const names = knownFolderNames([{ label: "读书笔记" }]);
  for (const label of BUILTIN_FOLDER_LABELS) assert.ok(names.includes(label), label);
  assert.ok(names.includes("读书笔记"));
  assert.equal(new Set(names).size, names.length);
  assert.match(folderNameProblem("入门", names), /已有同名文件夹「入门」/);
  assert.equal(isCoreStandardFolderLabel("原则"), true);
  assert.equal(isCoreStandardFolderLabel(" 草稿 "), true);
  assert.equal(isCoreStandardFolderLabel("入门"), false);
  assert.equal(isCoreStandardFolderLabel("读书笔记"), false);
});

test("folderCreateErrorText maps backend error codes to modal messages", () => {
  assert.equal(
    folderCreateErrorText("TARGET_EXISTS: folder already exists", "读书笔记"),
    "已有同名文件夹「读书笔记」，请换一个名称。",
  );
  assert.equal(
    folderCreateErrorText("INVALID_INPUT: folder must not contain path separators", "a/b"),
    "文件夹名称不能包含 /、\\ 或控制字符。",
  );
  assert.equal(
    folderCreateErrorText("INTERNAL: disk full", "新主题"),
    "INTERNAL: disk full",
  );
  assert.equal(folderCreateErrorText("", "新主题"), "创建文件夹失败，请稍后重试。");
});

test("folderDisplayName translates only built-in folders and preserves custom labels", () => {
  try {
    setLocale("zh-CN");
    assert.equal(folderDisplayName({ id: "drafts", label: "草稿" }), "草稿");
    assert.equal(folderDisplayName({ id: customFolderId("通知"), label: "通知" }), "通知");
    setLocale("en");
    assert.equal(folderDisplayName({ id: "drafts", label: "草稿" }), "Drafts");
    assert.equal(folderDisplayName({ id: "principles", label: "原则" }), "Principles");
    assert.equal(folderDisplayName({ id: customFolderId("草稿"), label: "草稿" }), "草稿");
    assert.equal(folderDisplayName({ id: customFolderId("通知"), label: "通知" }), "通知");
    assert.equal(folderDisplayName({ id: customFolderId("Settings"), label: "Settings" }), "Settings");
    assert.equal(folderDisplayName({ id: customFolderId("读书笔记"), label: "" }), "读书笔记");
  } finally {
    setLocale("zh-CN");
  }
});
