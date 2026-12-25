import { initialMetadata, initialVerifications } from "./documentSeed";
import { verifiedRecord, type DocumentMetadata, type VerificationRecord } from "../types/documents";
import { initialNotes, type Block, type Folder, type Note } from "./workspace";

interface DemoGroup {
  key: string;
  label: string;
  tag: string;
  kind: "knowledge" | "project" | "log";
  existing: string[];
  count: number;
  batch: number;
  titles: string[];
}

const TITLE_POOLS: Record<string, string[]> = {
  principles: ["先记下来，再慢慢连成网", "给重要判断留下一句依据", "把事实、推测和待验证分开写", "让旧结论在过期前回到眼前", "可回看比记得多更重要", "为每次判断标上适用范围", "不要把草稿误当成可信结论", "先写清楚问题，再寻找答案", "记录一次改变想法的瞬间", "允许笔记被后来的自己修正"],
  craft: ["先收敛问题，再开始搜索", "用自己的话复述关键结论", "为不确定的信息留一个问号", "把大问题拆成可回答的小问题", "在对话前列出已经知道的事", "请 AI 先给依据再给答案", "把每次复盘只写成一个判断", "不要在忙碌时做永久决定", "用具体例子检验抽象原则", "让质疑先于同意出现", "把一次失败改写成检查清单"],
  projects: ["桌面端体验走查", "知识库信息架构", "检索结果的质量门槛", "索引重建与校验", "本机 MCP 接入清单", "AI 写入前的确认边界", "图谱的降级展示", "长列表与分页体验", "设计稿与原生实现同步", "离线场景下的错误提示"],
  research: ["访谈整理：笔记何时被重新打开", "检索路径复盘：从关键词到原文", "知识复核的触发时机", "标签体系与归档成本", "长文档拆分与回看节奏", "反向链接的实际使用记录", "笔记标题的命名习惯", "导入旧文档后的整理顺序", "为什么有些摘录再也没被看过", "把会议记录放回项目上下文"],
  meetings: ["周会纪要：本周聚焦与取舍", "项目同步：依赖与风险", "设计评审：细节决定一致性", "一对一：下一步成长方向", "阶段性回顾：我们学到了什么"],
  reading: ["关于注意力的摘录", "长期主义的边界条件", "写作是思考的脚手架", "复杂系统里的局部决策", "从信息过载到主动检索"],
  growth: ["每月回看：哪些习惯真正有效", "把反馈变成可验证的下一步", "给自己留出不被打断的时间"],
  ideas: ["一个还没有名字的想法", "如果笔记会主动提醒过期", "关于图谱呈现的灵感片段"],
};

const GROUPS: DemoGroup[] = [
  { key: "principles", label: "设计原则", tag: "设计原则", kind: "knowledge", existing: ["knowledge-web", "trusted"], count: 21, batch: 0, titles: TITLE_POOLS.principles },
  { key: "craft", label: "工作方式", tag: "工作方式", kind: "knowledge", existing: ["ai-first"], count: 12, batch: 0, titles: TITLE_POOLS.craft },
  { key: "projects", label: "项目", tag: "项目", kind: "project", existing: ["decisions", "desktop", "release"], count: 13, batch: 0, titles: TITLE_POOLS.projects },
  { key: "research", label: "研究笔记", tag: "研究笔记", kind: "knowledge", existing: [], count: 25, batch: 0, titles: TITLE_POOLS.research },
  { key: "meetings", label: "会议记录", tag: "会议记录", kind: "log", existing: [], count: 18, batch: 1, titles: TITLE_POOLS.meetings },
  { key: "reading", label: "阅读摘录", tag: "阅读摘录", kind: "knowledge", existing: [], count: 16, batch: 1, titles: TITLE_POOLS.reading },
  { key: "growth", label: "个人成长", tag: "个人成长", kind: "knowledge", existing: [], count: 14, batch: 2, titles: TITLE_POOLS.growth },
  { key: "ideas", label: "灵感草稿", tag: "灵感草稿", kind: "knowledge", existing: [], count: 9, batch: 2, titles: TITLE_POOLS.ideas },
  { key: "empty", label: "待整理", tag: "待整理", kind: "knowledge", existing: [], count: 0, batch: 2, titles: ["待整理"] },
];

const UPDATED_LABELS = ["今天 10:24 更新", "今天 09:48 更新", "昨天 18:20 更新", "12 月 18 日更新", "12 月 16 日更新", "上周更新"];

function demoBlocks(id: string, title: string): Block[] {
  return [
    { type: "lead", id: "lead", html: `围绕「${title}」留下的示例笔记，用来展示大量笔记时的浏览、检索与回看。` },
    { type: "heading", id: "points", level: 2, text: "把结论放回它的上下文" },
    { type: "p", id: `${id}-body`, html: "先写下结论，再补充它的适用范围、来源与下一次复核时间。这样，笔记不只是一份记录，也能成为以后仍可使用的依据。" },
    { type: "tasks", id: `${id}-tasks`, items: [
      { id: `${id}-task-1`, done: true, html: "说清楚这篇笔记要回答的问题" },
      { id: `${id}-task-2`, done: false, html: "补上适用范围与下一次回看时间" },
    ] },
    { type: "quote", id: `${id}-quote`, html: "记录的价值，不只在写下的一刻，也在被再次找到的时候。" },
  ];
}

export interface ManyLibrarySeed {
  notes: Record<string, Note>;
  metadata: Record<string, DocumentMetadata>;
  verifications: Record<string, VerificationRecord>;
  folders: Folder[];
}

/** `?state=many`: 128 notes across 9 folder batches, matching the design volume. */
export function buildManyLibrary(): ManyLibrarySeed {
  const notes: Record<string, Note> = JSON.parse(JSON.stringify(initialNotes)) as Record<string, Note>;
  const metadata: Record<string, DocumentMetadata> = JSON.parse(JSON.stringify(initialMetadata)) as Record<string, DocumentMetadata>;
  const verifications: Record<string, VerificationRecord> = JSON.parse(JSON.stringify(initialVerifications)) as Record<string, VerificationRecord>;
  for (const group of GROUPS) {
    const existing = group.existing.filter((id) => notes[id]);
    const generatedCount = Math.max(0, group.count - existing.length);
    for (const id of existing) {
      notes[id] = { ...notes[id], folder: group.key };
      const meta = metadata[id] ?? { summary: "", kind: group.kind, status: "active", tags: [group.tag], appliesTo: [], sources: [], reviewAfter: "2027-03-18", expiresAt: "", supersededBy: "" };
      metadata[id] = { ...meta, kind: group.kind, tags: [group.tag] };
    }
    for (let index = 0; index < generatedCount; index += 1) {
      const ordinal = index + 1;
      const id = `${group.key}-demo-${String(ordinal).padStart(2, "0")}`;
      const cycle = Math.floor(index / group.titles.length);
      const title = `${group.titles[index % group.titles.length]}${cycle > 0 ? ` · 续记 ${cycle + 1}` : ""}`;
      notes[id] = {
        id,
        title,
        tag: group.tag,
        folder: group.key,
        updated: UPDATED_LABELS[index % UPDATED_LABELS.length],
        reviewRequired: false,
        backlinks: [],
        blocks: demoBlocks(id, title),
      };
      metadata[id] = {
        summary: `示例笔记「${title}」，用于大量笔记场景的浏览、筛选与分页。`,
        kind: group.kind,
        status: "active",
        tags: [group.tag],
        appliesTo: [],
        sources: ["大量笔记演示数据"],
        reviewAfter: "2027-03-18",
        expiresAt: "",
        supersededBy: "",
      };
      verifications[id] = verifiedRecord("用于演示大量笔记时的浏览与分页，不代表真实资料或事实。");
    }
  }
  return {
    notes,
    metadata,
    verifications,
    folders: GROUPS.map(({ key, label, batch }) => ({ id: key, label, batch })),
  };
}
