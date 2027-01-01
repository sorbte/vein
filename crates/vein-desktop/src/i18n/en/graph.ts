// English catalog additions for graph views, review helpers and shared data labels.
const graph: Record<string, string> = {
  // Graph view labels, details, controls and accessibility copy
  "图谱还是空的": "The graph is empty",
  "新建一篇笔记，或在左侧打开已有笔记，链接关系会出现在这里。":
    "Create a note or open an existing one on the left, and its links will appear here.",
  "当前筛选下没有可显示的节点": "No nodes match the current filters",
  "在右上角的更多菜单里打开「显示孤立笔记」。":
    "Turn on “Show isolated notes” in the more menu at the top right.",
  "没有可显示的笔记": "No notes to show",
  "在右上角的更多菜单里调整筛选条件。": "Adjust the filters in the more menu at the top right.",
  "三维图谱": "3D graph",
  "{nodes} 个节点 · {edges} 条链接 · 当前显示 {rendered} / 上限 {max}":
    "{nodes} nodes · {edges} links · showing {rendered} / limit {max}",
  " · {count} 条未解析引用": " · {count} unresolved references",
  "（已隐藏 {count} 条）": " ({count} hidden)",
  "搜索节点": "Search nodes",
  "搜索后回车，如 笔记标题": "Press Enter to search, e.g. note title",
  "搜索图谱节点": "Search graph nodes",
  "图谱视图选项": "Graph view options",
  "拖动旋转 · Ctrl/⌘ 拖动平移 · 滚轮缩放 · 点击节点查看":
    "Drag to rotate · Ctrl/⌘-drag to pan · Scroll to zoom · Click a node to view",
  "节点详情": "Node details",
  "关闭节点详情": "Close node details",
  "{count} 条链接": "{count} links",
  "暂无链接": "No links yet",
  "相邻笔记": "Neighboring notes",
  "另有 {count} 个相邻节点": "{count} more neighboring nodes",
  "还没有与其它笔记建立链接。": "No links to other notes yet.",
  "这条引用没有对应的本地笔记。请检查标题是否正确，或补写同名笔记后重新打开图谱。":
    "This reference has no matching local note. Check the title or create a note with that title, then reopen the graph.",
  "已归档笔记只能取消归档或删除，请在工作区的归档管理弹窗中操作。":
    "Archived notes can only be unarchived or deleted. Use the archive manager dialog in the workspace.",
  "图谱选项": "Graph options",
  "显示": "Show",
  "显示孤立笔记": "Show isolated notes",
  "显示断链/未解析引用": "Show broken / unresolved references",
  "图谱视图控制": "Graph view controls",
  "退出全屏图谱": "Exit fullscreen graph",
  "全屏图谱": "Fullscreen graph",
  "退出全屏 (Esc)": "Exit fullscreen (Esc)",
  "全屏图谱 (Esc)": "Fullscreen graph (Esc)",
  "缩小图谱": "Zoom out graph",
  "缩小": "Zoom out",
  "放大图谱": "Zoom in graph",
  "放大": "Zoom in",
  "当前笔记": "Current note",
  "未解析引用": "Unresolved reference",
  "孤立节点": "Isolated node",
  "相连节点": "Connected node",
  "当前显示 {count} 个节点。": "Showing {count} nodes.",
  "已取消选中": "Selection cleared",
  "已聚焦：{name}": "Focused: {name}",
  "已选中：{name}": "Selected: {name}",
  "已聚焦：{name}，{degree} 条链接": "Focused: {name}, {degree} links",
  "没有找到「{query}」": "No match for “{query}”",
  "节点「{query}」当前不可显示": "Node “{query}” cannot be shown right now",
  "，其中 {count} 个已归档": ", {count} archived",
  "。当前焦点：{name}": ". Current focus: {name}",
  "笔记节点：当前显示 {rendered} 个 / 上限 {max} 个{archived}{focus}。方向键在当前显示的节点间切换，Enter 或空格查看详情。":
    "Note nodes: showing {rendered} of up to {max}{archived}{focus}. Use the arrow keys to move between visible nodes; press Enter or Space to view details.",
  "图谱以单个可聚焦图层提供键盘操作：方向键在节点间切换，Home 和 End 跳到首尾，Enter 或空格打开节点详情，再次按空格或 Escape 取消选中；Ctrl 或 Command 加方向拖动可平移视图；全屏时按 Escape 退出全屏。":
    "The graph offers keyboard control through a single focusable layer: arrow keys move between nodes, Home and End jump to the first and last, Enter or Space opens node details, and Space again or Escape clears the selection; Ctrl- or Command-drag pans the view; press Escape to exit fullscreen.",

  // Archived-node markers and canvas prefixes
  "已归档 · {title}": "Archived · {title}",
  "{title}（已归档）": "{title} (archived)",
  "含 {count} 篇已归档（空心圆）": "Includes {count} archived (hollow circle)",

  // Backlink panel labels (render-time helpers in lib/backlinks.ts)
  "backlink::引用": "Reference",
  "块引用": "Block reference",
  "标题引用": "Heading reference",
  "提到了这篇笔记": "Mentioned in this note",
  "来自「{heading}」": "From “{heading}”",

  // Folder validation and creation errors (lib/folders.ts)
  "已有同名文件夹「{name}」，请换一个名称。":
    "A folder named “{name}” already exists. Choose another name.",
  "文件夹名称无效，请检查后重试。": "Invalid folder name. Check it and try again.",
  "创建文件夹失败，请稍后重试。": "Could not create the folder. Please try again later.",

  // Patrol filter toasts and search snippets
  "已在书库中筛选待复核笔记": "Library filtered to notes due for review",
  "已在书库中筛选已过期笔记": "Library filtered to expired notes",
  "已在书库中筛选断链/引用笔记": "Library filtered to notes with broken links / citations",
  "已在书库中筛选评审相关笔记": "Library filtered to review-related notes",
  "{count} 字": "{count} characters",

  // AI/MCP client configuration helpers and backend guards
  "Bearer <访问令牌>": "Bearer <access token>",
  "仅包含 {protocol} 地址（{url}）。": "Includes only the {protocol} address ({url}).",
  "加密功能仅在桌面应用中可用": "Encryption is only available in the desktop app",
  "当前页面不是原生后端的真实工作区":
    "This page is not a real workspace served by the native backend",

  // Verification record labels shown by trust/review UI
  "本人（人工核实）": "Self (human-verified)",
  "AI 核实": "AI verified",
  "未记录": "Not recorded",
  "人工（human）": "Human (human)",
  "AI（ai）": "AI (ai)",
  "未评审": "Not reviewed",
  "有效可信（trusted）": "Valid and trusted (trusted)",
  "未信任（untrusted）": "Not trusted (untrusted)",
  "需要重新评审（review）": "Needs re-review (review)",
};

export default graph;
