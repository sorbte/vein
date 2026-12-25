import {
  emptyMetadata,
  emptyVerification,
  verifiedRecord,
  type DocumentMetadata,
  type VerificationRecord,
} from "../types/documents";

const knowledgeWeb = verifiedRecord(
  "依据项目 README 与架构文档整理，概念与现有实现一致。",
);

export const initialMetadata: Record<string, DocumentMetadata> = {
  "knowledge-web": {
    summary: "把知识写进一张网：以 Markdown 为唯一真源，用信任、连接与复核让知识持续可用。",
    kind: "knowledge",
    status: "active",
    tags: ["设计原则"],
    appliesTo: ["知脉桌面端"],
    sources: ["README.md", "docs/ARCHITECTURE.md"],
    reviewAfter: "2027-03-18",
    expiresAt: "",
    supersededBy: "",
  },
  trusted: {
    summary: "只有来源、核实者与适用时间可追溯的结论，才值得进入默认检索上下文。",
    kind: "knowledge",
    status: "active",
    tags: ["设计原则"],
    appliesTo: ["搜索与评审"],
    sources: ["README.md", "docs/ARCHITECTURE.md"],
    reviewAfter: "2027-03-18",
    expiresAt: "",
    supersededBy: "",
  },
  "ai-first": {
    summary: "AI 回答前先检索本地知识库，再用完整上下文核实后作答。",
    kind: "knowledge",
    status: "active",
    tags: ["工作方式"],
    appliesTo: ["所有 AI 会话"],
    sources: ["README.md", "MCP 工具说明"],
    reviewAfter: "2027-03-18",
    expiresAt: "",
    supersededBy: "",
  },
  decisions: {
    summary: "记录当前界面与编辑体验已经确认的设计决定。",
    kind: "project",
    status: "active",
    tags: ["工作方式"],
    appliesTo: ["桌面编辑体验"],
    sources: ["设计原型与已确认的迭代反馈"],
    reviewAfter: "2027-03-18",
    expiresAt: "",
    supersededBy: "",
  },
  desktop: {
    summary: "把书写、整理与回看放进一个安静的桌面工作台。",
    kind: "project",
    status: "active",
    tags: ["项目"],
    appliesTo: ["Tauri 桌面端"],
    sources: ["当前设计稿与迭代反馈"],
    reviewAfter: "2027-03-18",
    expiresAt: "",
    supersededBy: "",
  },
  release: {
    summary: "用于核对桌面端核心编辑与页面交互范围的检查清单。",
    kind: "project",
    status: "active",
    tags: ["项目"],
    appliesTo: ["桌面端增量交付"],
    sources: ["当前设计原型范围"],
    reviewAfter: "2027-03-18",
    expiresAt: "",
    supersededBy: "",
  },
};

export const initialVerifications: Record<string, VerificationRecord> = {
  "knowledge-web": knowledgeWeb,
  trusted: verifiedRecord("依据项目 README 与架构文档中的信任评审规则整理。"),
  "ai-first": {
    ...verifiedRecord("依据项目 README 的 MCP 工具与真实会话验证记录整理。"),
    trust: "review",
    reviewRequired: true,
    reviewedBy: "human",
    reviewedAt: "2026-12-18 10:12",
    reviewBasis: "依据项目 README 的 MCP 工具与真实会话验证记录整理。",
    bodyChanged: true,
    staleReason: "正文在上次评审后发生变更，需要重新确认依据。",
  },
  decisions: {
    ...verifiedRecord("记录本次界面改版已经确认的设计决定。", "2027-03-18", "2026-12-17 16:40"),
    trust: "review",
    reviewRequired: true,
    reviewedBy: "human",
    reviewedAt: "2026-12-17 16:40",
    reviewBasis: "记录本次界面改版已经确认的设计决定。",
    bodyChanged: true,
    staleReason: "正文在上次评审后发生变更，需要重新确认依据。",
  },
  desktop: verifiedRecord("依据当前设计稿与已经确认的迭代反馈整理。", "2027-03-18", "2026-12-16 09:30"),
  release: verifiedRecord("用于演示任务清单与多标签页切换。", "2027-03-18", "2026-12-15 09:20"),
};

export const metadataForNewNote = (tag: string): DocumentMetadata => emptyMetadata(tag);
// Human-authored notes start trusted by origin; no review basis is required.
export const verificationForNewNote = (): VerificationRecord => ({
  ...emptyVerification(),
  trust: "trusted",
  reviewedBy: "human",
});
