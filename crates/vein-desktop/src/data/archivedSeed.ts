import type { Note } from "./workspace";
import { verifiedRecord, type DocumentMetadata, type VerificationRecord } from "../types/documents";

const weekly: Note = {
  id: "weekly",
  title: "每周回顾",
  tag: "记录",
  folder: "projects",
  updated: "12 月 14 日更新",
  reviewRequired: false,
  backlinks: [],
  blocks: [
    { type: "lead", id: "lead", html: "这一周写下的内容，有多少还能在需要时被找到？" },
    { type: "heading", id: "done", level: 2, text: "写完与回看" },
    {
      type: "p",
      id: "weekly-p",
      html: "把零散的记录放回它所属的分组，也给暂时用不到的内容一个归档的位置。",
    },
    {
      type: "tasks",
      id: "weekly-tasks",
      items: [
        { id: "weekly-task-1", done: true, html: "整理设计原则分组" },
        { id: "weekly-task-2", done: false, html: "为三条结论补上复核日期" },
      ],
    },
    { type: "quote", id: "weekly-quote", html: "把本周写下的判断，放回它所属的那张网里。" },
  ],
};

export const initialArchivedNotes: Record<string, Note> = { weekly };

export const initialArchivedMetadata: Record<string, DocumentMetadata> = {
  weekly: {
    summary: "每周记录写下的内容，并回看哪些值得继续信任与连接。",
    kind: "log",
    status: "archived",
    tags: ["记录"],
    appliesTo: ["个人回顾"],
    sources: ["本周记录"],
    reviewAfter: "2027-03-18",
    expiresAt: "",
    supersededBy: "",
    archiveReturnLabel: "项目",
  },
};

export const initialArchivedVerifications: Record<string, VerificationRecord> = {
  weekly: verifiedRecord("示例回顾记录，用于展示阅读态的引用与任务。", "2027-03-18", "2026-12-14 09:10"),
};
