import type { Block, Folder, Note } from "./workspace";
import type { DocumentMetadata, VerificationRecord } from "../types/documents";
import { verificationForNewNote } from "./documentSeed";

export const WELCOME_FOLDER_ID = "getting-started";
export const WELCOME_NOTE_ID = "welcome";
export const WELCOME_FOLDER: Folder = { id: WELCOME_FOLDER_ID, label: "入门" };

const welcomeBlocks: Block[] = [
  {
    type: "lead",
    id: "welcome-lead",
    html: "欢迎来到知脉。这是一篇真正属于你的笔记。",
  },
  {
    type: "tasks",
    id: "welcome-tasks",
    items: [
      {
        id: "welcome-tasks-1",
        done: false,
        html: "把这一条改成你今天想记下的事",
      },
      {
        id: "welcome-tasks-2",
        done: false,
        html: '新建一篇笔记，再用 <code class="inline-code">[[入门笔记]]</code> 链接回来',
      },
      {
        id: "welcome-tasks-3",
        done: false,
        html: "不需要时，从「⋯」里归档，再到「归档」里永久删除",
      },
    ],
  },
  {
    type: "p",
    id: "welcome-close",
    html: "知脉把这些文字保存在本机，其余空间留给你自己写。",
  },
];

export const welcomeNotes: Record<string, Note> = {
  [WELCOME_NOTE_ID]: {
    id: WELCOME_NOTE_ID,
    title: "入门笔记",
    tag: "入门",
    folder: WELCOME_FOLDER_ID,
    updated: "刚刚创建",
    reviewRequired: false,
    blocks: welcomeBlocks,
    backlinks: [],
  },
};

export const welcomeMetadata: Record<string, DocumentMetadata> = {
  [WELCOME_NOTE_ID]: {
    summary: "",
    kind: "knowledge",
    status: "active",
    tags: ["入门"],
    appliesTo: [],
    sources: [],
    reviewAfter: "",
    expiresAt: "",
    supersededBy: "",
  },
};

export const welcomeVerifications: Record<string, VerificationRecord> = {
  [WELCOME_NOTE_ID]: verificationForNewNote(),
};

/**
 * Browser/Vite only: mirrors the real backend's first-run note so the
 * `?state=first-run` preview and UI smoke test exercise the same editor flow.
 */
export const WELCOME_LIBRARY_SEED = {
  notes: welcomeNotes,
  metadata: welcomeMetadata,
  verifications: welcomeVerifications,
  folders: [WELCOME_FOLDER],
};
