# 变更记录

本文件记录面向用户公开发布的版本和本地体验预览构建，并在顶部单列尚未公开发布的版本。项目仍在开发调试阶段，**只发布 preview 预览版，不发布生产版或任何正式版本**；Release 标题与资产命名使用英文。此前未公开发布的内部迭代与内部会话记录不再逐条列出，也不随公开仓库发布。实际发布日期、下载文件与校验值以 [GitHub Releases](https://github.com/sorbte/vein/releases) 为准。

## 0.2.0-preview.12 — Preview（本地体验构建，2026-12-30；尚未公开发布）

> 当前唯一版本源 `release/preview.json` 已升为 `0.2.0-preview.12`；该版本用于新的本地体验安装，但尚未打 tag、推送到 GitHub Release 或公开发布。最新公开发布仍是 `0.1.0-preview.12`，其产物不包含以下改动。本条目记录在笔记链接与行内加密字段末尾使用中文输入法时的吸收修复，以及软件、正式设计与回归的同步。

### 修复

- **问题与复现**：在链接文字末尾（含点击链接尾部和链接紧后边界）或行内加密字段显示文字末尾、字段紧后使用中文输入法时，拼音预编辑文字（如 `zhong`）、提交后的中文与全角标点（如 `中文，`、`，`）会被写进链接文字或加密字段标签，扩大标签范围；英文输入法下直接输入的 ASCII 字母、数字和符号原本不会进入标签。正式设计原型也能复现。
- **根因**：桌面端 `handleTrailingInlineBeforeInput` 只处理 `insertText` / `insertReplacementText`，遇到中文输入法的 `insertCompositionText`（`isComposing`）直接跳过；正式设计 `editor.js` 的尾部逃逸也只处理普通 `insertText`。此外，Chromium 会把紧后文本节点 offset 0 的 IME 光标再归属到前一个内联元素，单纯把选区移到紧后文本节点仍不足以避开标签。
- **修复**：桌面端在 `compositionstart` 检测到末尾内联标签（链接或非空加密字段标签；空加密标签保留原有占位编辑行为）后，临时在标签后插入零宽光标锚点并把选区放到锚点之后，使拼音预编辑与提交都真正发生在外侧普通文本节点；组合期间不重写 live DOM，以免 Chromium 丢失预编辑范围，并在 `compositionend` 清除零宽锚点、保持光标、规范化 DOM 且只记录一次编辑历史。直接 `insertText` / `insertReplacementText` 分支不再因 `isComposing` 跳过，与正式设计 `editor.js` 的 `compositionstart` / `compositionend` 规则一致。边界识别覆盖标签后父级、紧后文本节点 offset 0 与包裹容器；任务、待办、列表、表格与代码块的内联输入路径共享同一组合状态约束。组合开始前先结算此前输入；组合期间不改写 live DOM、不提交历史与自动保存中间态；组合结束时按一次编辑提交，取消或未产生变化时不新增历史、也不清空重做栈。零宽锚点仅用于组合期间定位，组合结束即删除，不进入保存内容。
- **行为**：光标位于链接文字末尾或链接紧后，中文拼音预编辑在链接外的普通文本中出现，提交中文与全角逗号后链接文字保持原样；加密字段的显示文字与 payload 保持不变，新文字落在字段之后。连续多段中文输入与全角标点均留在外侧；在链接或加密字段标签中间开始组合仍编辑标签本身；英文、数字、ASCII 符号的直接输入与普通文本行为不变。
- **历史内容与边界**：本次不改写已保存的用户笔记、Markdown 链接语法、加密 payload、字段长度限制、空标签占位或数据格式。

### 兼容影响

本次只修改桌面端编辑器输入法组合与尾部逃逸处理、正式设计原型匹配规则、UI 回归、设计注解与项目文档/版本元数据；未改 Rust/Tauri、MCP、加密算法或密钥库、持久化格式、布局、视觉与文案。真实链接标签、普通文字、直接在标签中间编辑和字段中间编辑保持原样；不自动改写已有笔记。

### 测试验证

- `pnpm typecheck` 与 `pnpm build` 在修正后通过。
- UI 回归新增两条真实 Chrome 用例：`Chinese IME composition at wikilink and encrypted field tails stays outside the labels` 覆盖链接/加密字段标签末尾、父级紧后边界、紧后文本节点 offset 0、包裹链接边界、任务与待办/列表项、连续中文与全角逗号、标签中间编辑，断言标签文字与 payload 不变、预编辑与光标在标签外、零宽锚点不残留；`delayed Chinese IME composition records one edit and undo keeps the direct input before it` 在直接输入后 80 ms 开始组合、停留 950 ms（超过 750 ms 历史分组窗口）再提交并撤销，断言撤销只移除本次中文、不出现拼音预编辑且保留直接输入。用例总数由 45 增至 **47**。完整 `pnpm test:ui` 实测 **47/47 passed, 0 failed**（约 87.7 秒，87728.6 ms），两条新增用例在完整套件中通过；15 个前端纯逻辑 `.test.ts` 文件实测 **110/110 passed**（约 0.44 秒，436.8 ms）。
- 正式设计 `editor.js` 已同步同一规则，设计 README 增加 `.12` 修复条目与中文输入法尾部行为说明，新增 `editor-ime-tail-01` 规则注解（总数 70→**71**，命中 count=1）；实测 **13 个 HTML** 双尺寸校验 **ISSUES 0**、**71 条注解全部命中**，临时确认设计稿及本地预览服务已删除；设计版本占位同步为 `0.2.0-preview.12` / 下一演示 `0.2.0-preview.13`。
- 本轮不改 Rust 源码，因此未重跑 Rust；`.9` 的 runtime 108 与 desktop 98-1-1 仅是历史记录，不计作 `.12` 的测试结果。预览元数据与文档已同步为 `.12`，下一演示版本占位为 `.13`；`.12` 尚未打 tag 或公开发布。

## 0.2.0-preview.11 — Preview（本地体验构建，2026-12-30；尚未公开发布）

> 交付 `0.2.0-preview.11` 时唯一版本源 `release/preview.json` 为 `0.2.0-preview.11`；该版本用于当时的本地体验安装，当时尚未打 tag、推送或公开发布到 GitHub Release。最新公开发布仍是 `0.1.0-preview.12`，其产物不包含以下改动。本条目记录在待办、列表或正文的笔记链接文字内回车时出现蓝色裸 `id:` 的交互修复，以及软件、正式设计与回归的同步。

### 修复

- **问题与复现**：在待办列表（多选清单）中给文字插入真实笔记链接（稳定 id 的 `data-link="id:<ULID>"`）后，把光标放在链接文字内部末尾按 Enter，下一待办项出现蓝色裸 `id:01...`。
- **根因**：`splitEditableInline` 在链接边界通过 `cloneContents` 拆分时可能产生不含文字的空 `<a>` 外壳；内联清理随后用 `label = (textContent || data-link || "").trim()` 回退，把链接的内部稳定 id 显示为链接文字。桌面端 `sanitizeInlineHtml` 与正式设计 `safeInlineHtml` 都存在同一回退。原链接的文字和目标本身正确，问题不在用户数据或真实链接目标。
- **修复**：桌面端 `sanitizeInlineHtml` 与正式设计 `safeInlineHtml` 的链接分支现在只从实际文字取标签；标签为空时直接丢弃该锚点，绝不再以 `data-link` 充当可见文字。有文字的链接继续保留原有标签、`data-link`、`href` 与 class。该清理覆盖待办列表、无序/有序列表和正文段落的 Enter 拆分。
- **行为**：光标位于带稳定 id 的“未命名笔记”链接文字内按 Enter 时，原项保留完整链接，下一项为空白（`<br>`），后续待办不变，不再出现蓝色裸 `id:<ULID>` 或重复空链接；普通文本与真实有文字的链接保持原有行为。
- **历史内容**：已经保存到用户笔记的历史异常行不会被自动删除或改写，以免擅自修改笔记内容；可在该笔记中手动删除该行或使用撤销。本次修复防止新生成错误行。

### 兼容影响

本次仅修改桌面端内联 HTML 清理逻辑、正式设计原型匹配规则、UI 回归与设计/项目文档及版本元数据。未改链接 Markdown 语法、稳定 id 规则、外部笔记数据、持久化格式、Rust/Tauri、MCP、加密、布局、视觉或文案；真实链接与普通文本行为不变。已持久化的历史异常内容保持原样。

### 测试验证

- `pnpm typecheck` 与 `pnpm build` 在修正后通过。
- UI 回归新增真实 Chrome 用例 `Enter inside a task wikilink keeps the link in the original item and leaves the next item empty`，用例总数由 44 增至 **45**。新增用例已在稳定 id 链接上验证：原首项保留唯一“未命名笔记”链接与目标，下一项为 `<br>` 且无锚点、无裸 `id:`，后续任务不变。完整 `pnpm test:ui` 实测 **45/45 passed / 0 failed**（约 80.9 秒），新增用例在完整套件中通过；15 个前端纯逻辑 `.test.ts` 文件实测 **110/110 passed**。
- 正式设计 `safeInlineHtml` 已同步同一修复，设计 README 增加 `.11` 修复条目，新增 `editor-task-enter-01` 规则注解（总数 69→**70**），临时确认设计稿及本地预览服务已删除；13 个 HTML 的双尺寸校验实测 **ISSUES 0**，70 条注解全部命中。
- 本轮不改 Rust 源码，因此未重跑 Rust；`.9` 的 runtime 108 与 desktop 98-1-1 仅是历史记录，不计作 `.11` 的测试结果。预览元数据与文档已同步为 `.11`，下一演示版本占位为 `.12`；`.11` 尚未打 tag 或公开发布。

## 0.2.0-preview.10 — Preview（本地体验构建，2026-12-30；尚未公开发布）

> 交付 `0.2.0-preview.10` 时唯一版本源 `release/preview.json` 为 `0.2.0-preview.10`；该版本用于当时本地体验安装，当时尚未打 tag、推送到 GitHub Release 或公开发布。最新公开发布仍是 `0.1.0-preview.12`，其产物不包含以下改动。本条目记录用户标注并确认的弹窗四边留白修正，以及首次写入设计目录的强制规范。

### 改进与修复

- **统一全部弹窗的外部安全区**：`--modal-inset: 24px` 现在是所有 `.app-modal`、设置内二级 `.settings-sub-modal` 与通用确认 `.dialog` 的唯一外部留白基准，上、下、左、右均为 24px，不再混用 16 / 18 / 20 / 22px 的局部补丁。`tokens.css` 的 `--modal-footer-inset-bottom` 由 16px 改为 24px；基础 `.app-modal-head` 由 `20px 18px 14px 24px` 改为 `24px 24px 14px 24px`，`.app-modal-head-actions` 的顶部 1px 补偿归零。设置弹窗及其二级弹窗原本已是 24px 安全区，保持内部布局不变。
- **表单弹窗「笔记信息」四边修正**：头部顶部由 20px 调为 24px，字段左右内距保持 24px，底部按钮组的下缘由 16px 调为 24px；「保存信息」按钮到底边、右边均为 24px，标题左缘与顶部均为 24px。滚动区仍只滚表单内容，固定底部操作区不变。
- **「关于知脉」信息卡同步修正**：头部上/右由 20/18px 调为 24px；正文信息卡左右由 30px、底部由 28px 调为 24px；标题、关闭按钮、信息卡现在都落在同一 24px 安全区。补充重设计中的居中字标、品牌细线、简介与版本/GitHub 双栏信息卡，以及无 logo、仅保留产品事实的约束均不变。
- **其余弹窗统一**：通知中心头部与列表左右/底部、个人核实与「笔记信息」表单头/底、归档管理头部/滚动区/底部动作、AI 访问、可信状态、删除文件夹、重命名/移动、新建文件夹、设置次级弹窗与更新弹窗、关于与巡检详情/历史兜底态统一为 24px 四边；相关关闭按钮移除负外边距，按 32px 点击盒外沿对齐安全区。内部标签/输入、分区、内容到按钮组之间的节奏、弹窗宽高范围、文案、配色、控件尺寸与交互未改。
- **固化设计规范，防止再次出现**：设计目录 README 新增强制章节「弹窗四边留白规范（强制）」，要求所有 `app-modal` / `settings-sub-modal` / `dialog` 四边使用同一 24px，标题、字段/信息卡、底部操作组与关闭按钮按同一内边界对齐，滚动区不制造单边差，外部安全区与内部间距分离，并在真实渲染中逐面测量。`components-dialogs.html` 新增第 `comp-dialogs-13` 条弹窗留白强制规则便签，合计 69 条；临时审阅稿不随交付或公开设计目录保留。

### 兼容与影响

- 本轮是纯 CSS / tokens、设计文档和现有 UI 断言加强；不改组件状态逻辑、DOM 结构、交互、前端业务行为、Rust 后端、Tauri 命令、持久化数据、Markdown/vault、MCP 权限、加密行为或编辑器宽度。
- 全部内部间距（label/input、滚动内容与头尾固定区、按钮组内部 gap）保持原值；改动仅在外留白与关闭按钮点击盒位置。长内容弹窗在固定高度内仍可滚动。

### 测试与文档

- **前端验证**：`pnpm typecheck` 与 `pnpm build` 通过。本轮不新增 UI 用例，总数仍为 **44 项**；直接受影响的 7 项真实 Chrome 回归（笔记信息、归档管理、通知中心、全部删除、关于知脉、历史巡检兜底、设置反馈中的 AI 访问）已按 24px 几何断言加强；完整真实 Chrome 回归 **44/44 passed / 0 failed**（约 79.1 秒），15 个前端纯逻辑 `.test.ts` 文件 **110/110 passed**。断言覆盖：笔记信息标题左/上、字段左/右、保存按钮右/下均为 24px；关于知脉关闭按钮右/上及信息卡左/右/下均为 24px；通知中心关闭按钮与首条卡片左右 24px、头部标题/操作仍符合设计；归档标题/关闭按钮/底部操作按钮 24px；历史巡检关闭按钮 24px；AI 访问根容器四边 24px。
- **范围验证**：本轮无 Rust 源码改动，未重跑 Rust 测试，不将上一版本的 Rust 结果计作本轮重跑。`.9` 的 runtime 108 passed 与桌面 crate 98 passed / 1 环境权限失败仍作为上一版本历史记录保留。
- **设计验证**：主原型与正式设计 CSS 已同步；README 强制规范与 `comp-dialogs-13` 已加入。正式设计 **13 个 HTML 页面在 1440×900 / 1280×800 双尺寸实测 ISSUES 0**（0 脚本错误、0 横向溢出、0 重复 ID），**69 条注解全部命中**。临时草稿及其专用预览服务已删除，正式设计版本占位同步为 `preview.10` / 下一演示 `preview.11`；`design/vein-editor/refs/markup-components-dialogs.png` 为用户提供的标注截图，仅作本地复核素材，不纳入提交。
- **文档**：`release/preview.json`、`CHANGELOG.md`、`README.md`、`README.zh.md`、`SECURITY.md`、`docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md`、`docs/RELEASE.md`、`docs/USER_GUIDE.md`、`release/notes/preview.md` 与浏览器演示更新器同步到 `0.2.0-preview.10`（下一演示版本 `0.2.0-preview.11`、资产名同步）。`0.2.0-preview.10` 尚未发布到 GitHub Releases。

## 0.2.0-preview.9 — Preview（本地体验构建，2026-12-30；尚未公开发布）

> 交付 `0.2.0-preview.9` 时唯一版本源为 `release/preview.json` 的 `0.2.0-preview.9`；该版本用于本地体验安装，但尚未打 tag、推送到 GitHub Release 或公开发布。最新公开发布仍是 `0.1.0-preview.12`，其产物不包含以下改动。

### 改进与修复

- **重构“关于知脉”弹窗**：去掉左上角小字眉题“关于”，顶部改用与通知中心一致的标准 16px / 500 标题“关于知脉”和同一规格的右上角关闭按钮（32px 热区、16px 图标、右侧内缩 18px、顶部内缩 21px）。弹窗宽 440px，由头部和正文组成、零额外内边距；正文居中展示“知脉 Vein”字标（40px / 15px）、52×3px 品牌蓝紫细线、简介“本地优先的 Markdown 个人知识库”，底部双栏信息卡展示版本号和 GitHub 仓库链接。仍不显示 logo 或应用图标，只保留软件名、简介、版本与官方仓库链接，不加入更新按钮、许可长文或额外说明。GitHub 链接改用达标的蓝色链接与浅底悬停反馈，带外链图标。
- **统一“巡检详情”弹窗头部**：去掉左上角小字眉题，顶部统一为 16px / 500 的“巡检详情”标题与同一右上角关闭按钮；原巡检主题（如“2 条笔记需要重新评审”）作为正文中的 17px 标题，下方时间/只读巡检/共 N 项等元信息、摘要条、发现列表、统一“笔记筛选”与只读底栏保持不变。
- **简化通知中心操作**：移除右上角三点菜单按钮及其“全部标为已读 / 清除已读通知”菜单弹层，右上只保留统一关闭按钮。工具栏左侧保留“全部 / 未读”分段筛选；右侧改为两个**不含图标**的文字按钮：左侧“全部删除”（危险底色）、右侧“全部已读”（原“全部标记已读 / 全部标为已读”）。无未读时“全部已读”禁用，无通知时“全部删除”禁用。全部删除会同时删除已读与未读通知并将筛选重置为“全部”；清空后显示铃铛图标、“还没有通知”和“巡检与复核提醒会出现在这里。”，不显示“查看全部”。仍有历史通知但未读为零时继续显示“没有未读通知了”与“查看全部”。两项批量操作成功时显示顶部 Toast“已删除全部通知”/“已将全部通知标为已读”，失败显示错误 Toast。
- **全部删除持久化与巡检状态边界**：`vein-runtime` 新增 `clear_all_notifications`，通过 Tauri 命令 `runtime_clear_all_notifications` 与前端 `backendClearAllNotifications` 调用。它从持久化的 `patrol-state.json` 中原子删除全部应用内通知（不区分已读/未读），同时保留 `notified_keys` 去重键、`recent_run`、`last_run_at` 与巡检设置；清空通知不会让已见过的 finding 在下次巡检重复提醒，也不影响最近巡检记录。空列表调用幂等；保存失败时返回错误并保留内存中的原通知列表。原有 `clear_read_notifications` 与 Tauri 命令仅保留兼容，当前界面不再调用。
- **补齐设计同步遗漏**：`.7` 已实现的旧通知防御态（无 `run` 快照的运行时通知只展示自身标题、时间与正文，元信息标“历史通知”，发现区显示“这条历史通知未保存逐项发现明细。”）此前仅记录于设计便签，没有可视设计。本轮在正式设计 `components-dialogs.html` 增加 `#patrol-detail-legacy` 组件标本（“巡检详情 · 历史通知兜底”），主原型支持 `editor.html?patrol=legacy` 预览同一状态，并清理 `updates-about.css` 中“只保留应用标识”的过期注释。通知中心主原型与组件标本同步新头部、无图标双操作与新空态。设计便签总数 65→68，新增/更新了关于、巡检标题栏、历史通知兜底与通知批量操作规则；设计版本占位同步为 `preview.9` / 下一演示 `preview.10`。运行时仍会在加载旧状态时清理这类通知，兜底态只用于异常路径与设计审阅。

### 兼容与影响

- 全部删除仅作用于应用内通知中心及其持久化列表，不删除或修改任何笔记、元数据、巡检去重记录、最近巡检运行、巡检配置或系统通知设置。
- 关于与巡检详情的文案、按钮、键盘路径与数据不变；仅调整层级、头部和关于的排版。通知“全部已读”等价原“全部标为已读”，并新增全部清除；原只读通知 API 保留兼容。Markdown/vault 格式、MCP 权限、加密行为与标宽/超宽编辑器布局均未改。

### 测试与文档

- **前端验证**：`pnpm typecheck`、`pnpm build` 通过；15 个前端纯逻辑 `.test.ts` 文件 **110/110** 通过。`pnpm test:ui` 由 42 项增至 **44 项、44/44 passed / 0 failed**（约 79.5 秒）：新增通知批量操作回归，验证通知头部只有统一关闭按钮、三点按钮与菜单不存在、两个操作按钮顺序/无图标/危险样式正确；标记已读后计数与禁用态、后端调用和 Toast 正确；另一个用例验证“全部删除”同时移除一条已读与一条未读、持久化命令调用、计数归零、铃铛空态、无“查看全部”及按钮禁用。关于与历史巡检用例同步校验新头部、统一 32px/16px 关闭按钮规格和旧通知兜底内容。
- **Rust 验证**：`vein-runtime` 新增 `clear_all_notifications_removes_read_and_unread_and_keeps_dedupe`，覆盖同时删除已读/未读、原子写回、保留去重键与最近巡检、幂等与重启后不重复提醒；`cargo test -p vein-runtime -- --test-threads=1` 全量 **108 passed / 0 failed**，`cargo fmt --all -- --check` 通过。`cargo test -p vein-desktop -- --test-threads=1` 为 **98 passed / 1 failed / 1 ignored**；唯一失败是既有的 `vault_location::tests::failed_copy_removes_partial_target_and_leaves_source`（`vault_location.rs:498`），Windows OS error 1314「客户端没有所需的特权」属于本机环境权限限制，与本次改动无关，未计为通过。
- **设计验证**：正式设计目录 13 个 HTML 页面在 1440×900 / 1280×800 双尺寸 **ISSUES 0**（0 脚本错误、0 横向溢出、0 重复 ID），**68 条注解全部命中**；构建后的桌面软件浏览器界面与正式设计在本次改动范围内一致，亮暗主题均已检查。
- **文档**：`release/preview.json`、`CHANGELOG.md`、`README.md`、`README.zh.md`、`SECURITY.md`、`docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md`、`docs/RELEASE.md`、`docs/USER_GUIDE.md`、`release/notes/preview.md` 与浏览器演示更新器同步到 `0.2.0-preview.9`（演示下一版本 `0.2.0-preview.10`、资产名同步）。`0.2.0-preview.9` 尚未发布到 GitHub Releases。

## 0.2.0-preview.8 — Preview（本地体验构建，2026-12-30；尚未公开发布）

> 交付 `0.2.0-preview.8` 时唯一版本源为 `release/preview.json` 的 `0.2.0-preview.8`；该版本用于本地体验安装，但尚未打 tag、推送到 GitHub Release 或公开发布。最新公开发布仍是 `0.1.0-preview.12`，其产物不包含以下改动。

### 修复

- **超宽模式的块拖动柄过度靠左，窄窗口下还会被裁切**：超宽纸面原先只把 `.sheet` 的宽度铺到纸面左右 32px 安全区，没有为位于正文左侧 32px 的块拖动柄预留空间。在 1440×900、右侧栏展开时，拖动柄外沿紧贴纸面最左缘；在 1100px 宽时，拖动柄有一部分落到 `.doc-scroller` 左边界之外并被横向裁切。
- **左右同时预留等宽内槽，正文保持居中**：`crates/vein-desktop/src/styles/app.css` 的超宽 `.sheet` 现在使用 `padding-inline: var(--editor-gutter-x)`（32px）。超宽正文在两侧各保留 32px 内槽，仍以纸面中线居中，不再因拖动柄而只向右偏移。纸面左右外边距在 1440/1280/1200/1101px 宽且右栏打开时各为 32px，因此正文左右留白各 64px；1100px 及以下回退到 24px 纸面边距，左右各 56px；980px 及以下为 18px 纸面边距，左右各 50px。各断点两侧留白相等。
- **拖动柄是左侧留白内的浮层，不参与正文占位**：24px 的六点拖动柄浮在左侧 32px 内槽中，与正文保持原有 8px 间距，不再贴住纸面边缘。它只是叠在留白内的辅助控件，不单独参与占位，也不会挤偏或使正文左右留白失衡；在 1100px 及更窄的响应式布局中仍完整位于滚动容器内且可悬停操作。标宽模式的 `.sheet` 左右 padding 仍为 0，阅读宽度与既有布局不变。

### 测试与文档

- **桌面端验证**：`pnpm typecheck` 与 `pnpm build` 通过。`crates/vein-desktop/tests/desktop-ui.test.mjs` 新增真实 Chrome 回归 `wide editor keeps equal paper gutters while the floating drag handle stays inside the page`，在 1440×900、1280×800、1100×640 下验证 `.sheet` 左右 padding 均为 32px、正文相对纸面左右空白相等且符合各断点预期、拖动柄 24px 位于左侧内槽且未被滚动容器裁切、无横向溢出，并验证悬停后可见与可操作、切回标宽后 padding 恢复为 0 且布局不变。`pnpm test:ui` 由 41 项增至 42 项、**42/42 全部通过**；15 个前端纯逻辑 `.test.ts` 文件仍为 110/110 通过。本轮仅修改桌面前端 CSS 与 UI 回归测试，无 Rust 源码改动。
- **范围与影响**：只修复超宽模式的纸面留白与浮动拖动柄定位；不改变正文宽度模式的定义、标宽布局、Markdown 渲染、编辑数据、Rust 后端接口、巡检、MCP 权限或加密行为。
- **设计与文档**：正式设计稿 `design/vein-editor/app.css` 同步同一超宽 `padding-inline` 规则，保持与桌面前端一致；`release/preview.json`、`CHANGELOG.md`、`README.md`、`README.zh.md`、`SECURITY.md`、`docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md`、`docs/RELEASE.md`、`docs/USER_GUIDE.md`、`release/notes/preview.md` 与浏览器演示更新器同步到 `0.2.0-preview.8`（下一演示版本 `0.2.0-preview.9`）。`0.2.0-preview.8` 尚未发布到 GitHub Releases。

## 0.2.0-preview.7 — Preview（本地体验构建，2026-12-30；尚未公开发布）

> 交付 `0.2.0-preview.7` 时唯一版本源为 `release/preview.json` 的 `0.2.0-preview.7`；该版本用于本地体验安装，但尚未打 tag、推送到 GitHub Release 或公开发布。最新公开发布仍是 `0.1.0-preview.12`，其产物不包含以下改动。

### 修复

- **旧版巡检通知详情与最新巡检记录错配**：持久化在旧版格式中的巡检通知没有随通知保存当次巡检快照。点击这类旧通知时，弹窗标题和正文来自旧通知，而原前端在缺少通知快照时错误回退到全局最新的 `recentPatrol`，导致标题显示「巡检发现 1 个新问题」，详情却显示最新一轮的时间、「共 0 项」「巡检完成：未发现问题。」与空的发现列表。实际是两次不同巡检的数据被拼在一起，并非巡检误报。
- **运行时清理旧通知**：`vein-runtime` 在加载 `patrol-state.json` 时识别 `notifications` 中缺少 `run` 快照的旧通知（旧文件没有该字段，反序列化为 `None`），将这些旧通知移除并以原子方式写回状态文件；`notified_keys`、`recent_run`、`last_run_at`、现有有效通知及其各自快照保持不变。若清理结果写回失败，本次启动仍在内存中排除旧通知、记录一条 warning 供下次启动重试，不阻塞启动。新产生的通知继续保存各自当次 `PatrolRun` 快照。
- **前端防错回退**：巡检详情不再用 `runtimeInfo.recentPatrol` 补充没有快照的运行时通知，仅浏览器演示模式使用演示快照。若运行数据意外仍到达无快照的历史通知，防御路径只展示该通知自己的标题、时间与正文，元信息标记「历史通知」，发现区显示「这条历史通知未保存逐项发现明细。」，不再混入最新巡检的计数、时间、摘要或发现列表；新通知与清理后的正常数据不会进入该历史态。

### 测试与文档

- **测试**：`cargo test -p vein-runtime -- --test-threads=1` 全量 **107 passed / 0 failed**；`vein-runtime/src/patrol.rs` 新增 `legacy_notifications_without_run_are_pruned_and_persisted`，覆盖无 `run` 键的旧文件反序列化、旧通知过滤与磁盘写回、有效通知与去重集合/最近巡检保留；原状态文件往返与损坏隔离测试继续通过。`cargo fmt --all -- --check` 通过。
- **前端验证**：`pnpm typecheck`、`pnpm build` 通过；15 个前端纯逻辑 `.test.ts` 文件 **110/110** 通过；`pnpm test:ui` 由 40 项增至 **41 项**全部通过，新增 native mock 回归验证旧通知无 `patrolRun` 且最新巡检为 0 项时，弹窗标题/摘要/时间均取自旧通知，元信息含「历史通知」且不含「共 0 项」，明细区提示历史通知未保存逐项明细，不出现最新巡检的摘要或发现列表。
- **文档**：`release/preview.json`、`CHANGELOG.md`、`README.md`、`README.zh.md`、`SECURITY.md`、`docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md`、`docs/RELEASE.md`、`docs/USER_GUIDE.md`、`release/notes/preview.md` 与浏览器演示更新器同步到 `0.2.0-preview.7`（下一演示版本 `0.2.0-preview.8`）。本次为旧数据兼容和前端防错修复，不改巡检判定规则、通知触发策略、Rust 后端对外接口、密钥库或 Markdown/vault 数据格式；正式设计正常通知的视觉与交互无变化。`0.2.0-preview.7` 尚未发布到 GitHub Releases。

## 0.2.0-preview.6 — Preview（本地体验构建，2026-12-30；尚未公开发布）

> 交付 `0.2.0-preview.6` 时唯一版本源为 `release/preview.json` 的 `0.2.0-preview.6`；该版本用于本地体验安装，但尚未打 tag、推送到 GitHub Release 或公开发布。最新公开发布仍是 `0.1.0-preview.12`，其产物不包含以下改动。

### 改进

- **设置成功反馈统一走 Toast**：AI 与 MCP 配置、开关、权限与二级弹窗保存成功时不再在面板顶部追加“已即时生效并写入 .vein/config.toml…”等内联提示；只保留成功 Toast、校验/应用失败内联原因与失败 Toast。巡检与通知的开关、保存配置、立即运行巡检成功结果同样只通过 Toast，移除 `inspectNotice` 与 `settings-row-notice` 成功行；真实巡检失败仍就地显示原因。重建索引移除 `indexNotice` 和卡片内的内联结果行，成功只通过 Toast（真实“索引缓存已重建并写入本地缓存”、演示“索引缓存已重建（界面演示）”）反馈，真实失败 Toast 带错误详情；索引版本、最近校验、重建中状态与按钮 loading 继续更新。
- **移除冗余小字与说明**：AI 与 MCP 删除底部 `mcpStatusText` 常驻状态摘要与圆点，保留贴右的「诊断详情」按钮及可展开的诊断面板；删除浏览器演示脚注“界面演示，不注册系统后台任务。”。巡检与通知删除底部“当前：托盘驻留…”逐项摘要。加密密钥卡片下删除两条说明（真实密钥/恢复口令、AI 默认不返回明文）；卡片内指纹提示、保护方式与按钮保持不变。图谱节点上限、外观全局阅读样式、更新与关于的 GitHub Releases/SHA-256 三处底部说明删除，卡片内功能描述保留。AI 访问弹窗删除底部“所有内容都保存在这台设备上。”注释，保留只读摘要、访问入口/权限事实与「知道了」。
- **只保留必要说明与错误**：通用的 `.settings-inline-notice` 组件与错误态（MCP 校验、应用失败、巡检失败、密钥错误、Tauri key 错误、图谱非法输入等）保留；字段必要说明、卡片内简短功能描述、加载与 pending 状态、写权限下拉 200px/240px 规则和真实异步 Toast/失败回滚不变。清理软件端 `SettingsModal.tsx`、`Dialogs.tsx`、`pages.css`、`updates-about.css` 中不再使用的脚注/注记类与无用状态。
- **正式设计稿与软件同步**：`editor.html`、`editor.js`、`components-dialogs.html` 及共享 CSS 同步删除上述内联成功条、底部摘要/脚注与重复快照；设计原型把 MCP 提示改为仅错误使用的 `#mcpError`，成功只显示 Toast。`components-dialogs.html` 的 AI 访问弹窗、密钥卡片、设置快照同步清理；通用错误/内联提示组件标本继续保留。正式稿版本标签、设计 README 基线与注解同步到 `0.2.0-preview.6` / 下一演示 `0.2.0-preview.7`；新增 `editor-settings-feedback-clean` 注解，总数 63 条；组件仍为 6 张组件页 **95 个顶层示例**、**78 个图标**。
- **桌面端版本**：`release/preview.json`、`README` 中本地体验版本与演示更新器（当前 `.6`、下一演示 `.7` 及对应资产名）同步；`.5` 的视觉与交互同步保持不回退，正式设计目录继续被 Git 忽略。

### 测试与文档

- **UI 回归**：`desktop-ui.test.mjs` 由 39 项增至 **40 项**，全部通过。新增综合用例遍历七个设置分类，确认被删除的旧元素/文案均不出现且核心卡片仍在；真实点击 stdio 开关验证成功只出现 Toast 且无成功内联条；HTTP 令牌校验错误仍以 `role="alert"` 内联显示；立即巡检与重建索引仅 Toast、卡片与 generation/lastCheck 更新且无内联结果行；诊断详情按钮贴右并正常展开；AI 访问弹窗无 footnote 且保留事实与「知道了」。原加密密钥测试同步断言 `.key-note/.enc-keys-note` 为空并保留卡片 facts/hints/按钮检查。
- **纯逻辑与构建**：15 个前端 `.test.ts` 文件仍 **110/110** 通过（`src/lib` 12 文件 69/69）；`pnpm typecheck` 与 `pnpm build` 通过。构建后的桌面前端在 Chrome 中实测 AI 与 MCP、加密密钥、巡检、数据与索引、图谱、外观、更新七个页面无错误或横向溢出，Toast 与错误提示、诊断详情行为符合预期。
- **设计核对**：正式目录 13 个 HTML 在 1440×900 / 1280×800 下 0 脚本错误、0 横向溢出、0 重复 ID；63 条注解全部命中，`editor-settings-feedback-clean` 可定位；旧的内联成功条、底部摘要、密钥注记与 AI 访问脚注在所有正式页及重复快照中计数为 0。
- **文档与版本**：`release/preview.json`、`CHANGELOG.md`、`README.md`、`README.zh.md`、`SECURITY.md`、`docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md`、`docs/RELEASE.md`、`docs/USER_GUIDE.md`、`release/notes/preview.md` 与浏览器演示更新器同步到 `0.2.0-preview.6`（演示下一版本 `0.2.0-preview.7`）。本轮只改桌面前端组件/样式/测试/演示元数据/文档与设计原型，不改 Rust 后端、密钥库格式、Markdown/vault 数据格式、MCP 权限或加密保护语义；`0.2.0-preview.6` 尚未发布到 GitHub Releases。

## 0.2.0-preview.5 — Preview（本地体验构建，2026-12-30；尚未公开发布）

> 交付 `0.2.0-preview.5` 时唯一版本源为 `release/preview.json` 的 `0.2.0-preview.5`；该版本用于本地体验安装，但尚未打 tag、推送到 GitHub Release 或公开发布。最新公开发布仍是 `0.1.0-preview.12`，其产物不包含以下改动。

### 改进

- **视觉、品牌与启动同步**：设置弹窗及设置内二级弹窗统一为四边 24px、间隙 16px、头部 32px，导航与面板标题共用 40px 行高，标题、标签、卡片与底栏对齐；编辑器纸面统一上下 16px、左右 32px，顶栏与底栏采用成对对称内距，标题下距 16px、空态 16px 32px，并移除底部额外的滚动与纸面留白。设计采用的新彩色主标志与白底圆角应用图标同步到桌面端的 `public/brand`、Tauri PNG/ICO/ICNS 应用图标与 favicon；旧墨黑、纸白、旧彩色与母版文件移除，界面品牌位在浅/深色下统一使用新彩色主标志。启动页改为内联新主标志，加入呼吸、沿轮廓扫光与蓝紫光晕，保留三句 loading 文案、慢启动提示与进度条，`prefers-reduced-motion` 时停止动画。关于弹窗去掉 logo 与应用图标，只保留「关于」、知脉 Vein、简介「本地优先的 Markdown 个人知识库」、实际版本号与 GitHub 仓库链接。
- **编辑器操作栏不再被截断**：原实现的工具栏溢出估算把每个图标按钮按 28px 计算，而实际 medium 图标按钮宽 32px，累计误差使「更多编辑操作」按钮伸到编辑/阅读切换条下方。现在 `PaperEditor.tsx` 从工具栏真实 computed style 读取 `--control-height`、组间隙、分隔符宽、左右内距、溢出按钮宽度与 margin，块类型/标题选择器继续用 DOM 实测宽度；溢出菜单、键盘焦点、嵌套表格选择器与 ResizeObserver 保持不变。
- **书库窄栏不再裁切图标**：书库最窄 180px，而栏目名、四枚 32px 工具按钮、间距与内距共需约 193px。书库头部改为宽度容器：实际宽度不足时隐藏低信息密度的「笔记库」标题，让搜索、归档、筛选、新建文件夹四枚工具贴右显示；180px 下四枚图标完整可点，220px 起恢复标题，按钮、图标尺寸与点击区不变。
- **主题切换立即生效**：移除设计原型与桌面端 `SettingsModal` 中人为的 440ms（减少动效 100ms）延迟、定时器和旋转环；点击跟随系统、暗色或亮色后立即应用主题、提交选中态与 `aria-checked`。主题持久化、失败回滚、系统主题监听与本地存储保护保持原行为；编辑/阅读、通知筛选等本地分段也不再展示伪加载。
- **控件内 loading 只跟随真实异步**：设置中持久化开关（stdio、HTTP、HTTPS、后台定时巡检、通知、通知包含标题、通知暂停、托盘驻留、开机自启，以及真实 Promise 的自动更新）在写入在途时将目标态滑块显示内嵌旋转环、`aria-busy` 并禁用重复点击，每个控件按自己的请求结算与失败恢复。MCP 写权限复选列表在提交某项时仅该选项行尾显示旋转环并锁定该项，其他权限仍可操作。密钥读取 `.key-status.is-loading`、加密内容阅读与编辑的「正在解密…」状态补上一致的小旋转环；`prefers-reduced-motion` 下停动画但保留状态文字、环与无障碍属性。新增 `interaction-states.css` 统一这些状态，未给本地即时控件增加固定延时。
- **写权限下拉的长度与省略**：stdio / HTTP / HTTPS 写权限的触发框统一为常规 200px，不再因子项带说明而撑到 240px；摘要过长时单行以省略号收尾，`title` 保留完整摘要，箭头不被挤出。展开列表在选项带右侧 hint 时使用独立最小宽度 240px（受视口限制），确保「创建 / 修改 / 删除 / 加密」及释义完整可读；无 hint 的设置列表仍为 200px。
- **正式设计稿同步**：设计目录新增书库窄栏容器规则、主题即时切换、开关目标态内嵌转圈、复选列表项行尾转圈、密钥读取与加密字段解密 loading，以及写权限触发框 200px / 展开列表 240px 规则；`components-feedback.html` 的 `#switch-loading` 改为真实开关提交示例并新增 `#choice-loading`，`components-dialogs.html#settings-keys` 与 `components-editor.html#encrypted-field` 补入读取/解密帧，`components-controls.html#select-multi` 补入 200/240 宽度示例。组件清单更新为 6 张组件页共 **95 个顶层示例**（编号 00–94 连续；B 组 18→19）、78 个图标仍单独计数，62 条注解与设计 README 同步。设计目录继续被 Git 忽略，本轮临时审核稿已在核对后清理。

### 测试与文档

- **UI 回归**：`tests/desktop-ui.test.mjs` 由 33 项增至 **39 项**，全部通过。新增关于弹窗无 logo/仅事实与 GitHub 链接、编辑器操作栏在 1440/1280/1200/1101 且附加功能栏打开时无重叠、书库 180px 标题隐藏且四枚工具完整、外观主题点击即生效且全程无 pending/busy、系统通知持久化开关在途 spinner、以及原生 mock 下自动更新开关保持 pending 到真实 Promise 结算的回归；更新写权限下拉为触发框 200px / 带 hint 列表 240px 与完整标签释义断言，权限逐项切换的旧用例会等待在途锁解除，并补充权限选项 pending、密钥读取与解密 loading 断言。
- **纯逻辑与构建**：全部 15 个前端 `.test.ts` 文件在 Node 24 下 **110/110** 通过（其中 `src/lib` 12 个文件 69/69）；`editorLayout.test.ts` 更新为真实 32px 按钮、2px 组间隙、8px 分隔符、4px 总内距、32px 溢出按钮与 2px margin 的新基线，并保留旧 28px 估算会低估所需宽度的回归断言。`pnpm typecheck` 与 `pnpm build` 通过。
- **实测范围**：以构建后的桌面前端在 1440×900、1280×800 及更窄的 1340/1200/1101/1100 视口核对工具栏不与编辑/阅读切换条重叠；亮/暗主题检查设置弹窗四边 24px、编辑器纸面 16/32 与底栏对称、180/220px 书库标题与四枚工具、`创建、修改` 与四权限全选时的 200px 触发器及 240px 提示列表、开关与权限选项旋转环。启动页动画、选中态 reduced-motion 与关于弹窗在临时验证入口核对。本轮未在真实原生 WebView/DPAPI 环境手工点击验证密钥读取与加密文件选择；更新后的 Tauri 图标已生成 PNG/ICO/ICNS 并检查，但未在真实任务栏/系统托盘刷新后目视核对。
- **文档与版本**：`release/preview.json`、`README.md`、`README.zh.md`、`SECURITY.md`、`CHANGELOG.md`、`docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md`、`docs/RELEASE.md`、`docs/USER_GUIDE.md`、`release/notes/preview.md` 与浏览器演示更新器同步到 `0.2.0-preview.5`（演示下一版本 `0.2.0-preview.6`）；中文 README 的标识图片改用新彩色主标志。`scripts/package-desktop.mjs` 的便携包品牌清单与说明同步为新两份资产。此次只改桌面前端样式/组件/图标资源、设计原型与文档/版本，不改 Rust 后端、密钥库格式、Markdown 数据格式或 MCP 权限；`0.2.0-preview.5` 尚未发布到 GitHub Releases。

## 0.2.0-preview.4 — Preview（本地体验构建，2026-12-30；尚未公开发布）

> 交付 `0.2.0-preview.4` 时唯一版本源为 `release/preview.json` 的 `0.2.0-preview.4`；该版本用于本地体验安装，但尚未打 tag、推送到 GitHub Release 或公开发布。最新公开发布仍是 `0.1.0-preview.12`，其产物不包含以下改动。

### 改进

- **插入与编辑链接同步设计稿**：工具栏「插入链接」与悬停铅笔打开的编辑表单共用 `LinkEditForm` 的紧凑就地表单（`variant` 区分 insert/edit；portal 到 body；仅「文本 / 链接 / 确定」两字段与深色主按钮 `page-action is-primary`），移除搜索框右侧清空 X、旧标题、提示、状态行、取消按钮和键盘提示。两处结果加载后都不预选候选（首次 ↓ 首项、首次 ↑ 末项），加载中不提交。无光标/选区时插入按钮禁用；有选区时「文本」默认选中文字、「链接」初始为空，确认前不改正文、确认后用链接替换选区；选区位于已有链接内时，确认会在「链接」字段内联提示「选区已经在链接内；请把光标移到链接外再插入。」并保留表单，不生成嵌套链接或改写原链接；只有光标时先在光标处创建真实 `a.wikilink[data-insert-link-draft]` 占位「链接」，表单的文本输入实时改写占位文字、链接输入或选择候选实时更新占位 `data-link` 目标，按 Esc（先收列表再关弹窗）或再次点击工具栏「插入链接」会移除占位并恢复光标，点击弹窗外也会移除占位但不抢回焦点，确认才补全或写回链接；空目标在插入时校验并聚焦。编辑已有链接时打开保留当前文本与目标，输入或选择候选实时更新正文文字与 `data-link`，取消恢复打开前的文字与目标，确定后保存并保持更新。插入弹窗锚定选区或占位下方约 10px，编辑弹窗锚定链接下方约 10px。链接在 `data-link` 中仍按稳定 ID/原始目标规则解析，既有撤销/重做、自动保存和空块状态修复保留。
- **笔记链接改用链接蓝、无下划线**：`.wikilink` 改为 `--wikilink` 文字色（浅色 `#1f6feb`、深色 `#7aaaff`）、默认无下划线，悬停加深文字并显示浅蓝底，`focus-visible` 显示蓝色描边；桌面独立 HTML 导出的内联样式同步为蓝字无下划线。
- **链接与加密字段尾部输入边界**：在 `beforeinput` 捕获阶段识别光标位于 `a.wikilink` 或行内加密字段显示文字末尾、或父级紧跟其后骨架边界的情形，把普通输入重定向到元素后的文本节点；输入不会扩大链接或加密字段文字，在元素中间仍正常内联修改文字，悬停范围仍只覆盖字段本身。空加密标签的占位点击仍作为点击热区允许补写显示文字。
- **加密字段样式与光标占位插入**：行内加密字段及新插入占位统一为红色文字（`--encrypted`，浅色 `#dc2626`、深色 `#f25a5a`）、默认无锁标记与无下划线，悬停加深文字并显示浅红底；`.vein-secret-mark` 为存储/DOM 兼容保留但不再显示。工具栏锁按钮与插入链接共用当前内联光标可用状态，无光标/选区时禁用；只有光标时点击在光标处立即创建 DOM-only 的 `.vein-secret-field[data-secret-draft]` 占位，默认显示「加密文本」，显示文本输入实时改写占位标签；取消按钮、Esc 或再次点击工具栏锁按钮会移除占位并恢复光标（点击弹窗外也移除占位但不抢回焦点），确认在 `secret_create` 成功后用带 `data-secret` 的正式字段替换占位（失败保留占位并显示内联错误）；有选区时仍预填选中文字，确认前不创建额外占位、确认后替换选区。插入 popup 锚定选区或占位下方约 10px，编辑 popup 锚定字段下方约 10px；空标签仍合法且保留占位热区与密文 payload。
- **阅读模式显示加密明文预览**：编辑态继续使用「编辑 / 移除」悬停工具条与编辑 popup；阅读模式不再显示编辑工具条，改为悬停字段打开 `SecretReadPreview` 只读明文卡片（260px 宽、标题「加密内容」、浅灰圆角内容区、右上角 28×28 复制按钮）。明文通过 `secret_decrypt` 仅在卡片本地状态中保存；复制按钮写入剪贴板后显示勾选与「已复制」，卡片内没有输入框或编辑操作；鼠标从字段移入卡片时保持显示，离开字段与卡片约 160ms 后收起；在编辑器内容子树内以文档捕获处理滚动（含表格、代码块内部滚动），以及缩放、点击外部、切字段、切回编辑模式或组件卸载时关闭并重置状态；指针仍停在字段上时，`pointermove` 会保底重新打开已关闭的编辑工具条或阅读预览并校正位置。编辑 popup 仍只在编辑态可用。

### 测试与文档

- **测试**：`tests/desktop-ui.test.mjs` 现为 33 项真实 Chrome 回归，新增/更新覆盖插入链接双字段与锚点、无光标按钮禁用、占位链接与目标实时同步/取消恢复/确认、选区在已有链接内时确认被拒绝且不生成嵌套/不丢原链接、再次点击工具栏关闭并恢复光标、编辑已有链接实时与恢复、链接和加密字段尾部输入边界、链接/加密颜色与无下划线、加密光标占位与成功替换、编辑加密 popup 下锚、阅读模式明文卡片与复制按钮；原有编辑链接、空标签、跨字段保护、导出遮罩、延迟清理等用例继续保留。`pnpm typecheck`、`pnpm build`、15 个 `.test.ts` 纯逻辑测试文件与 `pnpm test:ui`（33/33）均通过。
- **文档**：`docs/ARCHITECTURE.md`、`docs/USER_GUIDE.md`、`docs/DEVELOPMENT.md`、`README.md`、`README.zh.md`、`SECURITY.md`、`docs/RELEASE.md`、`release/notes/preview.md` 与演示更新器版本已同步到 `0.2.0-preview.4`；设计原型与设计 README 已保留最终确认版本，并修正编辑已有链接原型搜索结果仍默认预选、首次 ↑ 定位不正确的残留不一致，使原型、README 与软件一致。此次仅同步前端界面/交互、设计原型对应脚本与文档，不改 Rust 后端、密钥库格式或 Markdown 数据格式。

## 0.2.0-preview.3 — Preview（本地体验构建，2026-12-30；尚未公开发布）

> 交付 `0.2.0-preview.3` 时唯一版本源 `release/preview.json` 为 `0.2.0-preview.3`；该版本曾用于本地体验安装，但尚未打 tag、推送到 GitHub Release 或公开发布。最新公开发布仍是 `0.1.0-preview.12`，其产物不包含以下改动。

### 修复

- **插入链接搜索结果默认不预选候选项**：按设计标注，工具栏「插入链接」在输入查询并加载候选后不再默认高亮第一项。此时所有候选的 `aria-selected` 为 `false`，没有 `is-selected` 类、没有选中勾、输入框没有 `aria-activedescendant`，状态行保持隐藏；只有用户按 ↑/↓ 或直接点击候选项后才出现选中态。首次按 ↓ 选中第一项、首次按 ↑ 选中末项，之后按原逻辑循环；Enter 仍按当前高亮候选插入，未选中时使用原始输入。加载态、180ms 防抖、过期响应保护、无结果文案、清空、Esc、点击选择及弹窗位置/样式均未改。
- **修改范围**：仅改工具栏「插入链接」；悬停铅笔打开的编辑已有链接表单及其候选选择行为、其他弹层/下拉、未标区域均未改。设计原型 `design/vein-editor/editor.js` 同步修改默认 `selected` 与方向键首次逻辑，设计 README 补充“初始不预选候选项”的说明。

### 测试与文档

- **UI 回归**：`tests/desktop-ui.test.mjs` 的 insert-link 用例先断言结果加载后 0 选中、0 勾、无 `aria-activedescendant`、状态行隐藏；再验证 ArrowDown 选中、指针点击、多个结果时首次 ↑ 选中末项 / 后续 ↓ 回到首项，以及失效查询不预选。`pnpm test:ui` 当前 29/29 通过；`pnpm typecheck`、`pnpm build` 通过；设计和构建后的软件均以 1440×900 实拍确认初始无选中、ArrowDown 后恰好 1 行选中/1 勾。
- **文档同步**：`docs/ARCHITECTURE.md` 与 `docs/USER_GUIDE.md` 更新插入链接“结果加载后不预选、方向键首次行为、Enter 语义”；版本源、README（中/英）、SECURITY、RELEASE、ARCHITECTURE、USER_GUIDE 的本地构建版本号同步到 `0.2.0-preview.3`，发布说明与浏览器演示更新器更新到 `.3` / 下一演示版本 `.4`。`0.2.0-preview.2` 的设计对齐项与保留边界保持不变。

## 0.2.0-preview.2 — Preview（本地体验构建，2026-12-30；尚未公开发布）

> 交付 `0.2.0-preview.2` 时唯一版本源 `release/preview.json` 为 `0.2.0-preview.2`；该版本曾用于本地体验安装，但尚未打 tag、推送到 GitHub Release 或公开发布。最新公开发布仍是 `0.1.0-preview.12`，其产物不包含以下改动。

### 改进与修复

- **插入链接改用共享远程搜索组件**：工具栏「插入链接」与悬停铅笔编辑已有链接共用 `RemoteSearch` 的触发框和 body portal 结果列表。触发器改为 `.remote-search` 结构，placeholder 为「搜索笔记标题或标签…」；结果列表（`.remote-search-menu`）锚在输入框下方约 6px、宽度随触发器，不再嵌套在旧 `.editor-link-popover` 中，也不再撑高弹窗。候选项为单行“文件图标 + 标题 + 右侧标签/更新时间 + 选中勾”。输入增加 180ms 防抖、搜索中 spinner、过期响应 token 与空结果/无匹配状态；空查询不再显示列表，点击列表不会提前关闭弹窗，键盘 ↑/↓/Enter、清空与 Esc 保持可用。编辑已有链接的现有行为保持不回退。
- **笔记信息下拉与 MCP 设置对齐设计**：笔记信息中的类型、状态、替代笔记下拉菜单改为 body portal，使用共享 `.info-select-option-text` 与右侧 `.info-select-check`，间距改为 6px，并补齐菜单内焦点、方向键、Home/End、Enter/Space、Esc 与滚动关闭。stdio 客户端配置 JSON 改为 `args` 单行紧凑格式，复制按钮恢复为主按钮；stdio/HTTP/HTTPS 三处写权限说明改为设计原文（不再追加“勾选或取消任一项都只影响该项。”）。
- **归档分组、顺序与删除确认**：归档时记录当前来源文件夹标签（`archiveReturnLabel`），归档管理按来源文件夹标签分组，再按书库文件夹顺序排序；初始「每周回顾」仍在「记录」下。取消归档或再次归档不会沿用旧来源标签。归档删除确认在 demo 与原生分支统一为设计文案：单篇「删除这篇归档笔记？」/「将永久删除，无法恢复。」/「直接删除」，多篇「删除这 N 篇归档笔记？」/「删除 N 篇」。
- **启动、引导与通知文案**：原生后端加载持续超过 4 秒后，启动页切换到设计稿的慢加载文案「知识库有点大，正在整理本地索引与连接…」，加载完成、失败或重试时复位计时器；首次启动窗口去掉设计没有的页脚上方分隔线；通知中心首条巡检动作改为「查看评审笔记」。
- **共享组件与测试加固**：新增 `components/editor/RemoteSearch.tsx`；`tests/desktop-ui.test.mjs` 新增 6 项真实 Chrome 回归（共 29 项），覆盖插入链接的 portal、防抖、加载、空结果、键盘与竞态，笔记信息下拉几何与键盘，stdio 配置与权限说明，归档分组/顺序与删除文案，通知文案，慢启动与引导页样式。已有加密字段回归的 Tauri mock 补齐最小窗口 metadata 与事件桥，避免瞬时 shell 检查产生 `currentWindow` 报错。`pnpm typecheck`、`pnpm build` 与 `pnpm test:ui`（29/29）通过。
- **文档同步**：`docs/ARCHITECTURE.md` 与 `docs/USER_GUIDE.md` 更新了共享远程搜索、归档分组、通知动作与慢启动行为；`README.zh.md` 同步通知动作文案；设计目录 README 修正了“插入链接仍是旧式浮层”的过期描述。版本源、README（中/英）、SECURITY、RELEASE、ARCHITECTURE 与 USER_GUIDE 的本地构建版本号同步到 `0.2.0-preview.2`。

### 保留与已知边界

- 加密密钥导出/导入弹窗的恢复口令“显示/隐藏”眼睛按钮是软件已有的可用性增强，当前设计未收录；本次保留，未删控件或改成设计中的提示语。该项仍需设计与产品确认唯一方向。
- `archiveReturnLabel` 是 UI-only 字段，不改后端 metadata schema。当前会话内归档/取消归档与前后端往返可维持来源分组；原生重启后优先用首个标签回退，缺少标签时才用显式持久化的 `folder`，不能保证所有无显式 folder 的历史归档在重启后仍按原文件夹分组。
- 设计原型的应用菜单/关于仍显示更早的版本占位，并与其 README 不一致；软件显示实际构建版本。该项属设计侧未完成，不是软件版本缺陷。

## 0.2.0-preview.1 — Preview（本地体验构建，2026-12-29；尚未公开发布）

> 交付 `0.2.0-preview.1` 时唯一版本源 `release/preview.json` 为 `0.2.0-preview.1`；该版本曾用于本地体验安装，但尚未打 tag、推送到 GitHub Release 或公开发布。最新公开发布仍是 `0.1.0-preview.12`，其产物与本页更早的发布条目不包含以下改动。

### 新增

- **加密秘密内容接入桌面端（行内字段）**：新式加密内容写作行内 Markdown 字段 `[显示文本](vein-secret:<无填充 base64url(紧凑 SecretBlock JSON)>)`，密文 payload 只在链接目标中，外层显示文本是可直接编辑的普通文字；显示文本可为空（空标签保留可点击的字段、锁标记与 payload），必须单行、最多 160 个 Unicode 字符，且不允许 CR/LF、其他控制字符或 U+2028/U+2029，渲染时还会防御性折叠异常换行。反引号行内代码中的同形字段只是示例/字面文本：core 的 extract/mask/replace 按 CommonMark 风格忽略单/多反引号及跨行 code span（未闭合按字面），不把它当作字段、不参与更新或重复 id 判断，也不改写它；实际加密字段不要放进行内代码。旧式 `vein-secret` 代码围栏块仍保持后向兼容的读取、解密与遮罩（命中旧围栏的 `vein_secret_update` 保持围栏形态）。编辑器工具栏的锁图标打开锚定插入 popup，支持用选中文字预填显示文本或自定义显示文本、必须填写实际加密内容；确认后生成并插入行内字段，随笔记自动保存。字段的悬停工具条只保留「编辑」「移除」两个纯图标；编辑 popup 通过桌面 Rust 命令显示、复制并保存实际内容，保存时只替换密文引用、外层显示文本不变；不提供独立的“查看加密内容”弹窗、页签或图标。清除格式、行内代码、粗体、链接、粘贴或插入字段等选区操作跨过或部分覆盖加密字段时会被阻止，不会删除或重建字段；字段前奇数个连续反斜杠在序列化时补一个反斜杠，避免 token 被转义而泄漏 payload。移除会立即解除加密、把外层显示文本恢复为普通文字、降级撤销/重做历史中对该 id 的引用，并把密钥库条目记为清理候选；条目只在当前笔记成功保存且没有其它脏笔记后，由 `secret_prune` 扫描全部已落盘笔记（行内字段与旧围栏）并仅清理不再被引用的条目，保存失败/冲突/未保存退出时保留，读取或密钥库失败/损坏时整体失败且不影响已成功的保存，缺失条目或缺失密钥库按已清理返回且不创建密钥库；对笔记编辑仍不可撤销（撤销不会复活字段）。Markdown 行内字段的密文只位于链接目标，显示文本可见；搜索索引、搜索片段、`vein-runtime` 导出与桌面“导出为独立 HTML”都不包含行内字段的密文 payload（桌面导出把字段降为显示文本并移除 `data-secret`）。旧围栏块在索引、片段与 runtime 导出中被遮罩，桌面编辑器内仍按普通代码块显示，但桌面导出现在也会把它替换为不含密文或围栏文本的占位提示（`此处原有一块加密内容，独立 HTML 导出不包含密文。`），其他代码块正常输出。
- **「加密密钥」设置分类、主密钥轮换与恢复备份**：设置新增第 7 个分类「加密密钥」（位于「AI 与 MCP」之后，锁图标）。切到该分类会自动确保当前 vault 的密钥库初始化，并显示真实主密钥卡片：系统自动生成、`MK-…` 指纹、保护方式（Windows 当前用户 DPAPI / 其他平台同目录 `0600` 设备密钥文件）、创建与最近轮换时间、真实 `secrets_count` 与已启用状态；界面不提供自定义密钥输入、不展示真实密钥、没有复制密钥按钮。确认「更换主密钥」只生成新主密钥并重新包裹全部现有数据密钥，不改写笔记，当前密钥库中的旧主密钥被替换。支持要求确认的恢复口令（至少 12 个 Unicode 字符）导出 `.veinkey` 备份，以及选择备份文件并导入恢复：备份使用 PBKDF2-HMAC-SHA256（600,000 次迭代）派生密钥，以 ChaCha20-Poly1305 加密，包含主密钥、每个秘密的数据密钥包裹与元数据，不含任何笔记正文；导入先校验格式/版本、口令、主密钥指纹与密钥包裹，再原子替换本机当前密钥库，并在当前 vault 路径与系统保护方式下重新写回，不改写笔记。若 `secret_key_status` 读取失败或密钥库损坏，页面仍展示错误、重试与不可用卡片，更换主密钥/导出恢复备份禁用而导入恢复保持可用，导入成功后刷新状态；桌面端真实 Tauri 命令与 Rust 测试还覆盖 `secret_prune` 延迟清理、损坏密钥库与缺失密钥库边界。
- **MCP 独立「加密」权限与写入/更新工具**：MCP 写权限增加第 4 项独立权限 `encrypt`（「加密」），规范顺序为 `create`、`modify`、`delete`、`encrypt`；stdio 启用后默认仍是创建+修改、HTTP/HTTPS 仍默认只读，所有默认值、旧 `mode`/`write_mode` 预设和旧配置迁移都不会隐式授予 `encrypt`，必须显式开启。CLI `config set-stdio` 新增独立 `--allow-encrypt`，与旧参数兼容；旧 `--mode` 预设不授予或保留加密权限。工具总数增至 16 个，新增 `vein_secret_encrypt`（输入 `display_text`/`plaintext`，显示文本须单行、可为空、最多 160 个 Unicode 字符且无换行/控制字符，在程序侧加密并登记新秘密，返回 `secret_id`、完整行内 `field`、`block` 与元数据，不写笔记、不返回密钥或明文；AI 把 `field` 原样放进 `vein_create`/`vein_update` 正文）与 `vein_secret_update`（输入笔记 `id`、当前 `expected_revision`、`secret_id`、`plaintext` 与可选 `lease_token`，复用现有数据密钥与新 nonce；先更新密钥库中的秘密元数据（`updated_at`），再按 `expected_revision` 与租约写回笔记字段，保留外层显示文本，两步不是同一事务：冲突或笔记写入失败时不返回成功且不改写笔记，但 `updated_at` 可能已更新且 DEK 不变所以旧密文仍可解；只返回新 revision、`field`/`block` 等密文引用与 receipt，不返回明文；反引号行内代码示例不计入重复 id）。全部 5 个秘密工具（`list`/`use`/`reveal`/`encrypt`/`update`）都要求「加密」，`vein_secret_update` 还同时要求「修改」；缺权限时 `READ_ONLY` 的 `required_permission` 相应为 `encrypt` 或 `modify`。
- **CLI 行内写入**：`vein secret add` 现在写入行内加密字段，`--display` 指定显示文本（须单行、可为空、最多 160 个 Unicode 字符且无换行/控制字符）、`--label` 作为兼容别名，非 generic 仍可用 `--kind`；`vein secret list` 返回密钥库状态与元数据，`rotate` 只重新包裹数据密钥，`show` 仍要求交互终端并再次输入 id 确认。每秘密 AI 使用策略、URL 白名单、`vein secret policy` 与 `--allow-url` / `--allow-chat-plaintext` 已移除。
- **桌面端与 Rust 测试覆盖**：前端新增 `secretMarkdown.test.ts` 与 `secretPrune.test.ts`（纯逻辑测试现为 15 个 `.test.ts` 文件），桌面 UI 回归覆盖加密字段插入/编辑/复制/保存/外层文本直改/移除、空标签、跨字段选区保护、奇数反斜杠、旧围栏导出占位、行内字段 HTML 导出不含密文 payload、延迟清理保存链路、密钥卡片与 7 个设置分类、损坏密钥库导入恢复、四项权限独立与焦点/错误处理；core/CLI/MCP/desktop 增加行内字段、显示文本校验与异常换行折叠、反引号行内代码忽略、密钥库完整性、主密钥轮换、恢复备份校验、更新复用 DEK 与新 nonce 及其失败边界、全部秘密工具的权限门控、三种 `block` 引用形式、无白名单 URL 校验、加密/更新流程与不泄漏明文、`secret_prune` 全库扫描与损坏/缺失密钥库边界等测试。UI 回归使用无头 Chrome 与 mock Tauri 命令（当前 23 个用例）；未在真实原生 WebView/DPAPI 环境手工点击验证备份文件选择与下载，真实桌面壳的密钥库/轮换/备份/加密/更新/移除及延迟清理 Rust 命令由单元与集成测试覆盖。

### 改进与变更

- **MCP 秘密工具语义更新**：`vein_secret_list` 只返回密钥库状态与秘密元数据（`id`/`kind`/`label`/创建与更新时间），不再包含或执行每秘密策略；`vein_secret_use` 的 `block` 接受旧 SecretBlock JSON 对象、完整行内字段或 `vein-secret:<payload>` 字符串，`action` 仍仅支持 `http_request`，改为使用 `validate_secret_request_url` 校验请求——只允许 https 或回环 http，拒绝 userinfo、query、fragment 与编码路径穿越，不跟随重定向，不再有每秘密目的地白名单。`vein_secret_reveal` 不再受程序侧 `allow_plaintext_to_chat` 门禁，只在用户于当前对话明确要求查看或允许返回明文时才应调用，返回后明文进入对话、模型上下文与客户端记录且无法撤回；该规则依赖客户端/模型遵守工具与协议指令，不是服务端密码学门禁。旧策略字段只保留在密钥库中用于完整性校验与迁移兼容，不再执行，也不出现在摘要/响应中。MCP `instructions` 与工具描述已同步 16 个工具、四权限及秘密工具规则：`vein_secret_reveal` 注解改为 `readOnlyHint:false`（仍 `idempotentHint:true`、`openWorldHint:false`），避免按只读自动放行；`vein_secret_update` 不再声称事务性/原子性，先更新密钥库元数据再写笔记，两步非事务且失败时笔记不变、元数据可能已更新；反引号行内代码示例不作为字段。
- **移除旧策略与“查看”交互**：删除每个秘密的 AI 使用策略、URL 白名单、`vein secret policy`、`--allow-url`、`--allow-chat-plaintext` 及相关界面/文档；桌面端不提供独立的“查看加密内容”弹窗、页签或图标，实际内容只在编辑 popup 中显示/复制/保存。旧 `vein-secret` 围栏块仍保持后向兼容。
- **安全边界如实说明**：更新/重新加密复用同一数据密钥并生成新 nonce，先更新密钥库元数据再写回笔记（两步非事务，失败时笔记不变但 `updated_at` 可能已更新）；旧密文对象或旧文件副本若被复制保留仍能解出旧值；更换主密钥只重新包裹现有数据密钥，旧恢复备份仍是独立副本；`vein_secret_encrypt` 生成后未写入/取消/撤销可能留下未使用的密钥库条目；移除加密对笔记编辑仍不可撤销，但密钥库条目只在笔记成功保存且无其它脏笔记后由 `secret_prune` 扫描全库未引用条目再清理，保存失败/冲突/未保存退出时保留；恢复口令丢失无法恢复；同一 OS 账户/进程权限可读取密钥库/DPAPI/设备文件并运行 `vein secret show`（交互终端确认不是密码学门禁）；桌面编辑弹窗的明文位于受信任 WebView 内存，前端可访问；`vein_secret_use` 无目的地白名单，`vein_secret_reveal` 的 `readOnlyHint` 为 false 且用户明确请求规则不是服务端门禁。桌面编辑器内旧 `vein-secret` 围栏块仍按普通代码块显示，但桌面 HTML 导出现也会把旧围栏替换为不含密文或围栏文本的占位提示，行内字段只保留显示文本；密钥库读取失败/损坏时仍可导入恢复备份。
- **文档同步**：README（中/英）、[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)、[docs/MCP_CLIENT_SETUP.md](docs/MCP_CLIENT_SETUP.md)、[docs/USER_GUIDE.md](docs/USER_GUIDE.md)、[SECURITY.md](SECURITY.md)、[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)、[SUPPORT.md](SUPPORT.md) 与 skill 权限说明已更新为当前实现，并清理与当前实现不一致的过期表述（包括权限数量、工具清单及已失效的旧限制说明）。版本源已升为 `0.2.0-preview.1` 并用于本地体验构建，尚未公开发布；最新公开发布仍为 `0.1.0-preview.12`。

### 修复与加固

- **移除加密改为保存后延迟清理**：桌面移除立即把字段恢复为普通文字、降级撤销/重做快照并通知 App，不再立即调用 `secret_remove`；App 仅在笔记成功保存（含归档/移动触发的保存）且没有其它脏笔记时，经 `secret_prune(ids)` 清理。后端扫描当前 vault 全部已落盘笔记（行内字段与旧围栏，反引号行内代码示例不计入），只删除不再被引用的密钥库条目并返回已清理（或原本缺失）的 id；一次 `secret_prune` 成功返回后，本次请求的全部 id 从内存队列退休（仍被引用的条目留在密钥库，之后再次从编辑器移除该 id 时会重新入队），避免每次保存重复全库扫描；保存失败/冲突/未保存退出时保留条目，读取笔记或密钥库失败/损坏时整体失败且不影响已成功的保存；缺失条目或缺失密钥库按已清理返回且不创建密钥库；队列仅存于当前会话内存，退出或未完成清理可能留下未引用条目但不会误删被引用密钥；`secret_prune` 委托核心 `prune_unreferenced_secrets`，在同一个 VaultLock 内完成扫描与一次批量删除/原子写回；`secret_remove` 底层命令仍保留但正常移除流程不调用。
- **显示文本校验与空标签**：core、MCP `vein_secret_encrypt` 与 CLI `secret add --display` 统一要求单行、可为空、最多 160 个 Unicode 字符，不允许 CR/LF、其他控制字符或 U+2028/U+2029；`render_inline_secret` 对异常换行防御性折叠。空显示文本在桌面端保留字段、锁标记与 payload，空标签区域可点击补回；相关纯逻辑与 UI 回归已补。
- **反引号行内代码与 Markdown 边界**：core 的 extract/mask/replace（MCP/CLI 共用）按 CommonMark 风格忽略行内代码中的同形 `[x](vein-secret:...)` 示例，支持单/多反引号与跨行 code span、未闭合按字面；示例不作为字段、不因 `vein_secret_update` 被改写、不因相同 id 触发重复错误，遮罩保持代码字面。前端同步实现最大反引号 run、跨行与未闭合按字面的 code span 匹配语义并修正原有测试假阳性；同时补空标签加载/保留、外层显示文本 160 字符与控制字符限制、跨加密字段选区保护、奇数尾随反斜杠序列化防泄漏等回归；清除格式、行内代码、粗体、链接、粘贴、插入字段等跨字段选区操作会被阻止；标题/表格/代码块/行内代码中的同形 token 或裸 payload 在导出中统一遮罩或占位。
- **桌面导出、密钥面板与注解**：桌面“导出为独立 HTML”现在把旧式 `vein-secret` 围栏块替换为占位提示 `此处原有一块加密内容，独立 HTML 导出不包含密文。`（其他代码块正常），行内字段只保留显示文本；桌面编辑器内旧围栏仍按普通代码块显示。`secret_key_status` 读取失败或密钥库损坏时显示错误、重试与不可用卡片，更换主密钥/导出禁用而导入恢复保持可用，导入成功后才刷新状态。`vein_secret_reveal` 的 `readOnlyHint` 改为 `false`（仍 `idempotentHint:true`、`openWorldHint:false`）；`vein_secret_update` 的文档与工具描述移除“原子”承诺，明确先密钥库后笔记的两步非事务语义。
- **测试与 CI**：新增 `src/lib/secretPrune.test.ts`，纯逻辑 `.test.ts` 现为 15 个；`.github/workflows/ci.yml` 已加入 `secretMarkdown.test.ts` 与 `secretPrune.test.ts`；桌面 UI 回归现为 23 项，覆盖空标签、显示文本限制、跨字段选区保护、多反引号/跨行 code span、奇数反斜杠、标题/表格/行内代码导出遮罩、旧围栏导出占位、延迟清理保存链路与损坏密钥库导入恢复等。

## 0.1.0-preview.12 — Preview（2026-12-29）

### 改进

- **笔记链接改用稳定身份绑定**：桌面端工具栏插入链接、`[[` 补全与选中文字转链接现在为真实笔记库中的笔记写入 `[[id:<ULID>|显示文字]]`（ULID 来自 frontmatter 的稳定 `id`），core 解析器、桌面前端、三维图谱与评审/巡检的断链判定都优先按 id 解析目标。笔记改标题或移动文件不再让这些链接失效；同名笔记、缺失 id 与重复 id 均明确按歧义/未解析处理，不会静默指向错误笔记；畸形或溢出 ULID 也不会归并到另一篇笔记。旧式 `[[标题]]` / `[[别名]]` / `[[路径]]` 链接继续兼容；修改标题时旧标题会保留为 `aliases`（除非被其它笔记占用、仅大小写变化或调用方显式提供 `aliases`），MCP 回执会标出隐式写入的 `aliases`，随后桌面端同步文件名的移动会把旧式标题/路径链接改写到新文件名，而 `id:` 链接保持原样。
- **编辑态内联编辑已有链接**：编辑态将鼠标移到正文 wikilink 上会显示四图标工具条（打开笔记 / 编辑链接 / 复制链接 / 移除链接）；链接文字可直接在正文中点入、选中和输入修改，不必先打开浮层。铅笔打开紧凑的「文本 / 链接 / 确定」表单，链接字段使用带 180 ms 加载、空结果与过滤的搜索列表，可切换目标并保留自定义显示文字；加载未结束时确定禁用且 Enter 不提交，结果可见时确定 / 文本字段 Enter 采用当前高亮候选（自动显示文字随目标标题更新），链接字段 Enter 先选中候选；无匹配或收起列表后可按输入保存旧式标题链接。文本为空或目标为空时禁止保存并聚焦对应字段，`Esc` 第一次收起候选列表、第二次关闭表单，点击表单内空白也可收起列表、点击表单外直接关闭。移除链接保留原文字，复制图标复制该链接的 Markdown；上述操作接入撤销/重做和自动保存。选择真实笔记库中的新目标时写入 `[[id:<ULID>|显示文字]]`，未修改的目标或文本字段回到初始显示时保持原目标（包括 `#标题` 锚点及标题含 `#` / `|` 的链接）；标题自身含 `#` / `|` 的稳定 id 链接也可按真实标题前缀安全地移除或修改锚点而不丢失笔记身份；旧式标题链接继续兼容。桌面端另外新增真实 Chrome 驱动的 `tests/desktop-ui.test.mjs` 回归测试并接入 CI。
- **桌面端控件尺寸统一**：设计稿的 `small / medium / large` 三档控件尺寸系统已同步到桌面端 `tokens.css` 与全部通用控件样式，默认 `medium`（高 32px、字 13px、图标 16px），`small` 为 28/12/14px，`large` 为 40/14/18px；输入内距、按钮内距、gap 与圆角同步变化。桌面端 63 处旧的 `page-action small` 全部改为默认 medium，弹窗页脚、设置、编辑器工具栏、笔记信息与新建文件夹输入框/按钮对齐到 32px；代码块标题栏、表格工具条、书库文件夹快捷按钮和图谱浮层按小型模块显式使用 small，首次启动主按钮使用 large，旧 `.small` / `.is-large` 仍作为兼容别名。`tests/desktop-ui.test.mjs` 新增真实浏览器断言，核对编辑器、设置面板、代码块、分段、开关与三档 `data-size` 的实际计算尺寸。

### 修复

- **MCP 写权限「创建 / 修改 / 删除」改为互相独立**：设置中的多选此前会强制联动，取消「创建」会清空其余选择，勾选「修改」或「删除」也会自动补上前置项；后端仅靠三档 `write_mode` 无法表达「仅修改」「仅删除」等组合。现在三个能力分别管理、勾选或取消任一项只影响自身，`stdio`、HTTP 与 HTTPS 各自独立保存 `permissions = ["create", ...]`；旧的 `mode` / `write_mode`、`write_enabled` 与 `allow_delete` 仅用于旧配置迁移和写出保守兼容镜像，`permissions` 存在时不再参与权限计算。旧配置按原语义迁移（完整读写保留创建+修改，只有显式删除许可才多出删除），部分组合在旧镜像中降为只读/不允许删除，避免旧客户端扩大权限。CLI 新增独立的 `--allow-create` / `--allow-modify` / `--allow-delete`（可任意组合）；旧 `--mode` 作为粗粒度预设先应用（`read-only` 清空三项、`create-only` 仅创建、`read-write` 创建+修改并保留当前删除），再由显式 `--allow-*` 覆盖对应项。MCP 工具按自身能力校验：读取/检索/列出文件夹始终允许，「创建」只控制 `vein_create`，「修改」控制更新、核实、信任、移动与租约，「删除」控制删除预览与删除；拒绝时返回 `READ_ONLY`，`details.reason = "permission_disabled"`、`required_permission`、当前 `permissions` 列表与 `tool`，`hint` 指导只开启所需项。设置页状态摘要、诊断信息与 MCP 提示文案同步改为独立权限说明，并新增纯逻辑与真实浏览器回归测试，验证全选后取消「创建」仍保留「修改」「删除」，以及从空集只勾选「修改」不会自动补上「创建」。
- **写权限多选列表的「修改」被挤成残字**：在设置 → AI 与 MCP 中打开写权限下拉时，右侧「更新、核实、信任、移动」占满原来的 200px 宽选项，左侧「修改」只剩约 3px 可见宽度，看起来像孤立的 `1`。现在带右侧释义的设置下拉把触发器与列表同步扩为 240px，选项名称和完整提示都正常显示；长标签仍遵循原有的收缩省略/悬停轮播规则。已补真实浏览器回归测试，检查三项标签不截断、提示不溢出且触发器与列表等宽。
- **含 `/` 的笔记标题丢失反向链接**：如 `CRM 通话记录/录音年度分表与归档定时任务小结` 此前被前端解析器误当作 Markdown 路径后缀目标，跳过标题/别名匹配，导致来源里明明有链接、目标的反向链接面板却为空。现在前端与 core 一致：含 `/` 的旧式目标仍按标题/别名匹配，同时保留路径后缀匹配；歧义仍然拒绝解析。已补回归测试。
- **空块插入链接后文字与占位提示重叠**：工具栏或 `[[` 菜单把 wikilink 程序化插入空块时，`data-empty` 没有同步，编辑态占位文字继续画在链接文字上。现在插入链接后会同步可编辑区的空状态，`Editable` 的输入路径与程序化路径共用同一判断，并补纯逻辑测试。

## 0.1.0-preview.11 — Preview（2026-12-28）

### 新增与改进

- **MCP 笔记规范与 `/skill` 提示词**：MCP 服务在 `initialize` 中声明 `prompts` 能力并提供 `skill` 提示词（客户端常见入口 `/skill` 或 `/mcp__vein__skill`，返回与 `skills/vein-knowledge/SKILL.md` 一致的正文，可附带任务文本）；`instructions` 与工具描述声明 11 个 `vein_*` 工具、笔记元数据字段、`folder` 选择规则与标题/正文规范。MCP 写入现在以 `INVALID_INPUT` 拒绝正文中的一级标题（含块引用/列表项内 H1 与顶级 Setext H1，忽略代码块与 HTML 注释）及误塞入的 YAML frontmatter，避免把 `title` 重复写进正文。
- **笔记文件夹归属**：frontmatter 新增可选 `folder` 字段作为书库展示分组（旧笔记无该字段时仍按标签映射，最后兜底「草稿」）；新增只读 MCP 工具 `vein_folders` 列出内置/现有文件夹与未归档笔记数，`vein_create` / `vein_update` 支持 `folder`（可传已有名称或新名称创建分组，`null`/空字符串清空）。CLI `create` / `update` 新增 `--folder`。桌面书库改为优先按显式 `folder` 归组，笔记信息弹窗新增文件夹字段；桌面后端向 UI 透传 `folder`（旧客户端省略该字段时保留原值）。
- **独立的 HTTP / HTTPS 访问方式与客户端配置**：桌面托管的本机 MCP 拆为「HTTP 访问方式」与「HTTPS 访问方式」两个完全独立的区块：各自有独立开关（点击开启后才展开设置）、独立 Bearer 访问令牌（首次开启自动生成，各自可生成/轮换/复制）、独立写权限（界面为「创建 / 修改 / 删除」多选，全不选为只读；后端按 `write_mode` + `allow_delete` 保存）、独立监听地址与端口（HTTPS 另有独立 TLS 证书，可自动生成自签名证书）；各自提供独立的「HTTP 客户端配置 / HTTPS 客户端配置」弹窗与复制按钮，只包含本协议地址（HTTP 为 `http://…:8790/mcp`，HTTPS 为 `https://…:8843/mcp`），令牌以 `<访问令牌>` 占位并提示替换。移除原来的共用总开关、共用令牌与共用写权限。`desktop-settings.toml` 改为分别写入 `[http]` 与 `[https]` 两表（每表含 `write_mode` 与 `write_enabled` 兼容镜像）；旧版共用单表配置读取时自动迁移（旧共享令牌与写权限复制给两个端点，旧总开关/协议开关映射为各自启用状态，冲突按只读保守处理），下次保存写出新结构并清理旧键。
- **MCP 永久删除保护**：新增只读工具 `vein_delete_preview`（按 id 返回将删除的标题、路径、文件夹、revision、不可逆警告、租约摘要与短期 `preview_token`；不修改笔记，annotation 为 `readOnlyHint: true`）；`vein_delete` 新增必填 `preview_token`，绑定 id 与 revision、10 分钟内有效。删除前必须先调用 `vein_delete_preview`，向用户展示确认卡并等待用户下一条明确确认，再带 `preview_token` 调用 `vein_delete`；令牌过期、目标或 revision 不一致时须重新预览并再次确认。令牌只校验预览与版本，不代表人工同意。新增独立于写权限模式的 `allow_delete` 能力：stdio 的 `[mcp.stdio].allow_delete`（CLI `vein config set-stdio --enabled true --mode read-write --allow-delete true`，省略 `--allow-delete` 时保留当前值）与桌面 `desktop-settings.toml` 的 `[http]`/`[https].allow_delete` 默认均为 `false`，仅 `read-write` 下生效；通过 CLI 或桌面写权限切到只读/仅创建会清空，旧配置读入 `false`，旧版共用单表配置迁移时不继承，升级后已有的 `read-write` 端点同样默认不包含删除，需用户在写权限中勾选。桌面设置将删除并入写权限多选：选项为「创建」「修改」「删除」，全不选为只读，勾选「修改/删除」自动包含前置权限，不再有独立删除开关。未开启删除时 `vein_delete_preview` 与 `vein_delete` 返回 `READ_ONLY`（`details.reason` 为 `write_mode` 或 `delete_disabled`，带 `hint`/`retryable`）。删除仍受 revision、租约与幂等约束，附件不删除；重试删除使用同一 `idempotency_key` 与 `preview_token`，成功后幂等重放返回 `already_deleted: true` 与回执。
- **MCP 写工具回执与错误指引**：`vein_create`、`vein_update`、`vein_verify`、`vein_trust`、`vein_move`、`vein_delete`、`vein_lease` 成功时在 `structuredContent.receipt` 返回统一回执，含 `tool`、`ok`、`summary`（中文一行）、`target`、`changed`、`warnings`，并按工具提供 `revision_before`、`revision_after` 与 `state`（`status`、`verified`、`trust`、`freshness`）；租约回执不含令牌，顶层仍返回租约令牌（`token`）。工具错误在保留 `code`/`message`/`current_revision`/`expires_at`/`details` 的同时新增 `hint`（下一步建议）、`retryable`（仅 `REVISION_CONFLICT`、`LEASE_HELD`、`BUSY`、`INDEX_UNAVAILABLE` 为 `true`）与 `field`（能判断时），文本结果同步带出 `hint`/`retryable`；权限错误不会建议用 CLI 或直接改文件绕过。
- **MCP 工具定义与 schema 收紧**：每个工具新增 `title` 与 `annotations`（`readOnlyHint`、`destructiveHint`、`idempotentHint`，`openWorldHint=false`）；输入 schema 新增 `additionalProperties: false` 与约束（`vein_read` 的 id/path `oneOf`、`vein_create` 的 verified/review 条件、`vein_update` 的 body/append 互斥、`vein_verify` 的 review 互斥、`vein_lease` 的 renew/release 条件必填 `lease_token`）。传入工具不接受的参数现在返回 `INVALID_INPUT`（含 `field` 与 `details.unknown_arguments`），不再被静默忽略。
- **首次启动选择笔记库位置，并可在设置中更换**：没有保存过位置时显示固定 **680 × 520** 的「选择笔记库位置」小窗口（不可调整大小或最大化，标题栏只保留最小化/关闭，不显示品牌标识也没有底部分割线；内容与操作栏四周统一 32px 留白）。默认候选为“文档/Vein”，可选择空文件夹或已有笔记库；只有点击「创建并打开笔记库」/「打开这个笔记库」才会写入或打开文件，不再自动新建空库。非空且不是知脉笔记库的目录会被拒绝；记住的位置无法访问时进入恢复页，可重试或改选。所选位置保存在本机配置目录的 `vault-location.json`；之后可在 **设置 → 数据与索引 → 笔记库位置 → 更改位置…** 更换：空目标「复制并切换」且保留原库，已有知脉笔记库「切换到此笔记库」；切换前先保存当前修改并停止旧运行时，失败回滚继续使用原位置。`--vault` / `VEIN_VAULT` 仍可直接指定。
- **「笔记库」文件夹创建、空文件夹持久化与拖拽换组**：书库改名为「笔记库」，视图选项（筛选）按钮右侧新增「新建文件夹」；弹窗校验空名、60 字符、路径分隔符/控制字符与重名。自定义文件夹（包括空文件夹）保存在 `.vein/folders.toml`，不创建磁盘目录；新增 Tauri 命令 `vein_folders`、`vein_create_folder`、`vein_delete_folder`。可按住笔记行拖到其他文件夹或空文件夹并保存新的 `folder` 分组，拖动时显示 ghost/目标高亮/「松开移至此处」并支持边缘自动滚动；成功后 6.5 秒内可撤销，保存失败只回滚分组并提示原因。删除文件夹只取消分组归属，不删除笔记；内置分组清空后仍会以空分组保留并提示。
- **全局悬浮滚动条**：书库、正文、右侧栏、设置与弹窗等滚动区域改用不占布局宽度的悬浮滚动条；滚动时显示，约 1.1 秒后淡出，支持悬停显示、拖动滑块与点击轨道，并覆盖运行中新增的弹层与 portal。
- **并发读写性能**：按 id 读取与写入定位改为经元数据校验的内存 id→路径缓存：每次只扫描文件元数据，未变文件复用缓存的 id，新增/变更文件才重新读取；命中候选仍从磁盘读取并重新核对 id，重复 id、外部改名/删除会通过校验发现，陈旧快照会失效重建，连续竞争时回退全量扫描。按 id 读取仍不获取 vault 写锁（未命中重试一次以容纳并发创建/移动），`reconcile`/`search`/`graph`/`backlinks`/`reindex`/`index_status` 使用独立的 `.vein/locks/index.lock`，不阻塞 Markdown 写入。写操作提交并释放 vault 锁后只在索引锁立即可用时才尝试刷新索引，忙时立即返回 `index_deferred`，不再排队等待 Tantivy 提交。`search` 在索引锁空闲时对账后查询；若锁正被其他更新占用，则直接查询最近一次已提交的索引快照，并在 `warnings` 中说明结果可能暂未包含并发更新（来源笔记仍逐一重读校验，稍后重试即可追平）。MCP 协议层遇到 `BUSY` 会自动做最多两次带抖动的短暂重试，仍失败才返回可重试错误。Windows 原子替换在目标文件正被无锁读者打开时会短暂重试并回退到原子重命名，避免并发读取偶发导致写入 `permission denied`。同一本机 DSH 多会话压测（6 写者、3 读者、3 搜索者，12 秒，合成小库）中，108/108 写入、28,658/28,658 读取、965/965 搜索全部成功且无 `BUSY`；读取 p95 1.6–1.8 ms、写入 p50 18–54 ms、搜索 p95 9.4–19.4 ms（本机合成参考，不是跨设备承诺）。搜索空闲提交时仍受 Tantivy 多文件同步耗时影响，个别长尾约 0.2–1.3 s。

### 破坏性变化

- `vein_delete` 现在必须携带 `vein_delete_preview` 为该 id 与 `expected_revision` 签发的 `preview_token`（以及原有的 `idempotency_key`）；缺少令牌或令牌不匹配返回 `INVALID_INPUT`。依赖旧调用方式或“直接删除”流程的提示词、脚本与技能需先预览并等待用户确认。
- `allow_delete` 默认关闭：升级后已有的 stdio `read-write` 配置与 HTTP/HTTPS `read-write` 端点也不能删除笔记，需用户在 CLI、配置或桌面设置中显式开启；`--allow-delete` 省略时保留当前值（升级后为 `false`），降级到非 `read-write` 会清空该许可。
- 未知工具参数不再被忽略，而返回 `INVALID_INPUT`；此前带有多余字段或拼错字段的调用会被拒绝。
- 工具错误对象新增 `hint`/`retryable`/`field`，工具列表由 9 个增至 11 个（新增 `vein_folders` 与 `vein_delete_preview`）；读取 `structuredContent.error` 或 `tools/list` 的客户端可按需适配（新增字段为向后兼容的增量）。

### 修复

- **`vein_trust` 省略 `trusted` 时静默撤销信任**：MCP 入口现在要求 `trusted` 必须显式为布尔值，缺失、`null` 或非布尔值返回 `INVALID_INPUT`（`field: trusted`）且不改变现有信任评审。
- **stdio 配置一处手改导致 vault 无法打开**：`[mcp.stdio]` 在非 `read-write` 模式下残留 `allow_delete = true` 时，读取会按失败关闭在内存中归一为 `false`（下次保存写回），不再让 CLI、桌面端或 `config set-stdio` 因配置校验失败全部不可用。

- **旧版回写导致 HTTP 重新可写**：读取 `desktop-settings.toml` 时，`write_mode=read-write` 与旧镜像 `write_enabled=false` 冲突按只读处理；`create-only` 不会被旧布尔值放宽。
- **笔记 `folder` 读路径**：手工编辑的不合法 `folder`（超长、含 `/`、`\\` 或控制字符）在读取与 `vein_folders` 中按缺失处理并回退旧标签映射/草稿，不再原样进入输出。
- **反向链接不显示，且无法回到引用位置**：反向链接面板此前只显示笔记里预设的静态记录，新写下的 `[[…]]` 链接不会出现。现在从当前载入笔记的正文实时派生所有已解析的 wikilink：显示来源、类型（引用/标题引用/块引用）、引文与所在小节；尚未解析到笔记的目标忽略。点击反向链接会打开来源笔记并滚动到对应链接所在块、短暂高亮；按住 `Ctrl/⌘` 点击强制在新标签页打开（来源已在标签栏时聚焦），同样定位。正文中的 wikilink 在阅读模式下点击可直接打开；`目标#标题` 会按标题文本或标题 slug 匹配并滚动到唯一标题高亮，重复标题不猜测定位；编辑模式下普通点击用于放置光标、`Ctrl/⌘` 点击打开。目标解析与 core 一致：带 `/` 的按 Markdown 相对路径后缀，不带 `/` 的按文件名 stem、标题或 frontmatter 别名；歧义或多篇命中视为未解析，只有 Markdown 规则零命中时才回退前端 id。面板页签与“有 N 篇笔记”按去重后的来源笔记数显示，列表仍保留每处引用，演示模式不再显示静态的旧种子反向链接。若跳转尚未完成就切走标签，旧的定位请求会被清除，之后重进不会意外滚动。
- **切换标签页后编辑态与内容状态被重置**：切换标签页、关闭标签或从链接返回时不再一律套用“已有笔记默认阅读”的默认值，而是为每个标签页保存并恢复编辑/阅读模式、右侧脉络/附加功能开合、大纲/反向链接选择、当前活动标题与正文滚动位置；未保存的正文编辑保持在标签状态中，普通切换与链接定位不会把保存的阅读位置误套到跳转上，只有关闭重开才回到默认（新标签/新笔记重置为大纲与空活动标题）。新建笔记或归档的异步请求尚未完成就切换标签时，结果回来不再覆盖这期间新开的标签或抢回焦点；归档非当前笔记也不会重挂当前编辑器。重复点击新建在首个请求完成前不会并发创建多篇。

## 0.1.0-preview.10 — Preview（2026-12-28）

### 修复

- **巡检详情“笔记筛选”**：原来统一跳转到宽泛的“仅显示评审”，遇到断链通知时可能看起来没有任何变化。现在按巡检类别落到对应评审分类：断链/引用、待复核、已过期分别筛选对应笔记；索引健康或其他无对应评审分类的巡检回退到全部评审相关笔记，并显示明确的 Toast 反馈。
- **图谱归档笔记区分**：归档笔记为保留链接解析仍出现在图谱中，但不再和活跃笔记画成相同的实心黑点——节点改为空心实线灰环，画布标签显示为弱化的“已归档 · 标题”，顶部统计注明“含 N 篇已归档（空心圆）”；归档节点不再获得活跃节点光晕，搜索/键盘播报、相邻节点和节点详情均标明已归档，且仍不能从图谱直接打开。普通笔记保持实心点，未解析引用保持虚线空心环。

## 0.1.0-preview.9 — Preview（2026-12-26）

### 改进

- **编辑器工具栏**：工具栏按实际可用宽度把放不下的尾部操作收纳到“更多编辑操作”，按编辑历史、文字格式、块快捷操作、插入分组；修复拖宽右栏或缩窄窗口时工具重叠的问题，窄窗口自动收紧头部间距，溢出菜单中的表格二级选择器与键盘焦点返回保持可用。
- **侧栏与顶栏布局**：左右栏拖拽、键盘调整与重新打开共享宽度预算，为编辑工具栏保留至少 260 px；避免拉宽一侧或恢复隐藏栏时挤压顶栏，同时保留左栏 180–340 px、右栏 228–360 px 的范围与双击默认值。
- **大纲**：右侧大纲固定单行、超出显示省略号；悬停或键盘聚焦时以 30 px/s 横向滚动显示完整标题，离开或失焦后复位，调整栏宽或编辑标题后重新测量；系统开启“减少动态效果”时直接显示结尾并保留键盘焦点环。
- **默认打开行为**：打开已有笔记默认进入阅读模式，只有新建笔记和新建空白标签页默认进入编辑模式；两者打开时右侧脉络默认收起。切换标签页、关闭或归档后的相邻标签以及通知打开笔记遵守同一默认；再次点击当前标签页保留当前模式与面板状态。
- **更新与关于**：顶栏新增“…”应用菜单，提供“检查更新…”与“关于知脉”；“关于知脉”以紧凑卡片仅显示应用图标、名称与版本号。设置新增“更新与关于”分类，只保留单个“自动更新”开关（默认关闭，开启后自动检查并下载、安装或重启前仍确认）与版本号。
- **预览版更新流程**：手动或自动从官方 GitHub Releases 检查预览版发布，选择当前平台安装包并流式后台下载，按 `SHA256SUMS.txt` 校验大小与 SHA-256；下载中可立即取消并恢复为可重新下载，旧下载线程不能覆盖新结果，失败显示原因并可重试。下载完成后展示版本与校验结果，只有点击“重启并安装”才会先保存未落盘笔记修改、再次核对安装包并启动系统安装程序、退出知脉；保存失败或冲突会取消安装，且绝不静默安装或重启。已验证安装包与状态保存在配置目录，重启可恢复待安装提示；应用升级到该版本或更高版本后旧安装包自动清理，不会重复提示、阻断后续更新或降级安装。

### 修复

- **单实例**：桌面端启用单实例保护（Linux 依赖会话 D-Bus）。重复启动只会唤回已有窗口，不再新增常驻进程、窗口或托盘图标；已有窗口最小化或隐藏到托盘时也会恢复显示。
- **操作提示**：修复 Toast 提示缺少可见状态而无法显示的问题；保存、复制 stdio 客户端配置等操作反馈会按设计稿显示在顶部。
- **通知中心“查看”**：运行时至通知中心点击“查看”不再无反应；巡检通知在通知中心上方打开二级“巡检详情”，列出产生该通知的那次巡检快照发现（保留历史巡检通知各自的发现，而不是总显示最近一次），统一由标题行的“笔记筛选”关闭弹层并跳转书库筛选。关闭巡检详情、点击遮罩或 `Esc` 只关闭二级弹窗并把焦点还给原“查看”按钮；通知仍标为已读且通知中心保持打开，“未读”筛选下会保留刚查看的已读通知直到切换筛选。笔记或设置目标缺失、未知目标现在会给出明确提示，不再静默。
- **冗余更新界面清理**：更新弹窗仅保留一次“软件更新”标题、一行版本/日期/大小元信息与真实发布说明；移除重复的当前版本、重复的“已可用”标题/说明及无用的 About 信息。巡检详情每条发现不再重复筛选按钮，仅保留统一的“笔记筛选”。

## 0.1.0-preview.8 — Preview（2026-12-26）

### 新增与改进

- **大规模对账与搜索**：Windows 上使用单次原生目录遍历同时取得对账所需的文件大小与修改时间，消除逐文件 `stat`；目录级规范化缓存避免逐文件解析路径。50,000 篇合成库的同机参考中，端到端搜索与无变更对账由约 4.9 秒降至约 0.5 秒。
- **并发公平性**：同进程 vault 锁改为 FIFO 公平排队；本机混合读写压测由出现 `BUSY` 改善为写入 40/40、读取 176/176 成功（跨进程锁仍按轮询/超时设计，客户端遇到 `BUSY` 仍应退避重试）。
- **峰值内存**：doctor 改为逐篇流式读取并在读取时完成诊断；全量重建借用现有 sources/graph 序列化并提前释放索引文档数据。独立 50,000 篇基准中 OS 峰值工作集约 1008 MB → 435 MB、峰值私有约 1058 MB → 451 MB，质量锚点保持 18/18、Top-1 12/12、MRR 1.0（同机合成参考，不是跨设备承诺）。
- **AI 知识整理 skill**：仓库新增 `skills/vein-knowledge/SKILL.md`，给外部 AI 客户端提供文章入库、去重、元数据、核实/信任与 wikilink 的可移植工作流；它不随桌面安装器分发，也不改变服务端权限/信任规则。
- **发布渠道与命名**：只保留 `preview` 版本源与 preview-only 发布流水线；不提供 production/stable 版本文件或正式发布入口。GitHub Release 标题为 `Vein <version> · Preview`，资产使用英文 ASCII 命名（`vein-<version>-...`）；预览版始终为 Pre-release。

### 预览边界

- 仅用于开发调试与预览，不等于生产可用；功能、数据格式、性能与接口仍可能变化，升级前请备份 vault 与配置。
- 未签名、未公证、无自动更新；真实用户 vault 未由发布方验收；Linux/macOS 安装包由 CI 构建，未完成真机原生桌面逐项验收；Windows 是目前覆盖最完整的平台。
- 15 分钟生产代码 release QA 长跑显示交互稳定、主进程内存平稳，但 WebView2 GPU 私有内存保留（结束约 313 MB）仍是已知风险。

## 0.1.0-preview.7 — 首个公开预览版

### 新增

- **本地知识库**：以 Markdown + YAML frontmatter 为唯一真源；支持普通笔记、标签、别名、类型、状态、摘要、适用范围、来源、替代笔记，以及复核/失效日期；索引缓存可删除、可重建。
- **桌面工作区**：Tauri 2 + React 19 + TypeScript 桌面端，支持书库、多标签页、归档管理、块编辑与阅读模式，以及标题、列表、待办、引用、提示块、代码块、表格、分割线与斜杠命令。
- **双向链接与图谱**：支持相对 Markdown 链接、`[[wikilink]]`、别名/标题锚点、块引用（`^block-id`）和嵌入；提供大纲、反向链接面板与三维自由链式图谱，图谱支持搜索、缩放、节点上限与断链/孤立节点显示选项。
- **检索**：`vein` CLI 与 MCP 使用 Tantivy 全文索引，支持中英文与代码/错误码、标签/类型/时效/信任过滤，并报告被省略的结果数；桌面 `Ctrl/⌘ + K` 可快速过滤当前已载入的笔记。
- **知识质量**：独立的核实与信任记录；读取时按 vault 时区派生 `fresh`、`review_due`、`unverified`、`expired`、`inactive` 状态；默认检索只返回活跃、未过期且有效可信的笔记；支持信任评审与摘要校验（非人工来源笔记在正文变化后失效，人工创建笔记按来源默认可信）。
- **AI 接入**：提供 `vein` CLI 与 9 个 MCP 工具的 MCP 服务（`vein_search`、`vein_read`、`vein_create`、`vein_update`、`vein_verify`、`vein_trust`、`vein_move`、`vein_delete`、`vein_lease`）。支持 stdio 以及由桌面应用托管的本机 HTTP/HTTPS；两个入口默认关闭，HTTP/HTTPS 默认只读，支持 Bearer 令牌、独立监听设置、TLS 证书（首次可自动生成自签名证书，也可替换为自己的 PEM）与写入开关。
- **本地运行能力**：后台只读巡检（评审/过期/信任、链接结构、索引健康）、应用内通知中心、系统通知、系统托盘驻留与开机自启；支持单篇笔记导出为自包含 HTML。
- **桌面体验**：纸白/墨台双主题、全局与单篇阅读样式、可调整的书库与脉络栏、入门笔记、笔记信息与信任状态编辑、重命名/移动、归档与永久删除、Markdown 复制与导出。
- **发布工程**：独立的预览版本源；Windows x64 便携包打包脚本；由 GitHub Actions 在原生 runner 上构建 Windows x64、Linux x64 与 macOS 通用预览版安装包的预发布流水线，以及发布说明、变更记录与开源社区文件。

### 预览版限制

- **预览阶段**：功能、数据格式与接口仍可能变化；请在升级前备份 vault，不要把它作为唯一副本。
- **分发与更新**：预览产物未进行代码签名或公证，也不包含自动更新；Windows SmartScreen 与 macOS Gatekeeper 可能拦截首次启动。macOS 上可在“系统设置 → 隐私与安全性”中允许打开，具体提示随系统版本而异，不构成保证。
- **安装包范围**：当前发布流水线打包桌面安装器，不单独随附 `vein` CLI；需要使用 stdio MCP 或命令行工具时，请从源码构建 CLI。CLI 与桌面端共享同一 vault 的数据与语义。
- **本地边界**：不包含云同步、账户、多设备协作或移动端应用；明文 HTTP MCP 只允许回环地址，非回环访问必须使用 HTTPS。当前桌面配置、令牌与 TLS 私钥为本地明文（Unix 下配置文件权限为 0600），请保护系统账户与磁盘。
- **删除语义**：删除是永久删除，没有回收站、软删除或内置撤销；AI 删除需遵守先获得用户明确同意的行为规则，但该规则不是系统强制门禁。
- **桌面搜索范围**：桌面快速搜索仅过滤当前已载入的笔记；完整索引检索通过 `vein search` 或 MCP 的 `vein_search` 提供。
- **信任模型边界**：时效与信任是质量/来源评审流程，不是防提示注入的硬边界；笔记内容始终应被视为数据而不是指令。
- **无遥测**：当前版本不收集遥测、不主动上传笔记。

### 更早的迭代

`0.1.0-preview.6` 及更早版本是公开体验版之前的内部开发迭代，未作为公开版本发布，因此不在此列出日期和逐轮变更；其内部记录未随公开仓库发布。
