# 变更说明

> 本文件按时间倒序记录项目的实质性变更。格式：版本 / 日期 → 新增 · 变更 · 修复 · 验证。
> 更早的 bug 修复详见 `docs/修复文档.md`，各模块的机制详见 `docs/` 下的专题文档。

---

## v0.11.2 — 2026-12-09 · TUI 改为 Claude Code 风格

**主题**：全屏 TUI 从重边框盒子改为 Claude Code 式极简终端观感。

### 界面变化

- 去掉状态栏、输入框的 box 边框；对话区不再每轮重绘整屏边框。
- 角色标签收敛：用户 `> text`、模型直接正文、工具 `● name(args=...)`、
  工具结果 `  └ ...`、`[completed]` 等内部终态行不再占据终端。
- 底部单行状态栏：`model · mode · ctx [██░░] 42% · ¥cost · in/out/cache`。
  ctx 复用真实 usage 累计，不引入字符数估算；低占用显示 `<1%` 且进度条至少一格。
- 输入框提示：`输入任务，/help 查看命令，Shift+Tab 切换模式`。
- **Shift+Tab 循环权限模式**（ask → auto → plan），同步到 PermissionManager，
  与 Claude Code 的标志性交互一致。

### 架构保持

纯受控结构不变：事件状态由 runTui 持有，App 只有输入/历史/提示等 UI 状态；
风格映射抽成 `src/tui/format.ts` 纯函数，12 条单测覆盖。

### 验证

- 全量 **292 → 304 条**（33 文件），四门禁全绿。
- 真实模型 TTY：真实 API 返回"收到"，run completed，`/exit` 正常退出；
  渲染为无边框单行状态栏，无重复历史，终态行已隐藏。
- 旧脚本断言 "fee" 字样改为匹配 `¥0.000000`，与新状态栏一致。

---

## v0.11.1 — 2026-12-09 · MCP 懒连接

**主题**：把 MCP 连接从启动关键路径移除，端到端单轮延迟下降约 43%。

### 问题

真实模型基准显示端到端单轮 5757ms，其中模型往返仅 855–1204ms。
拆解后：MCP SDK import 635ms + stdio 子进程握手约 2.2 秒，占启动开销大头。
原实现无条件 `startAll()`，即使任务完全不用 MCP 工具也要付这笔成本。

### 方案

工具元数据缓存 + 按需连接（兼顾"启动不连接"与"模型能看到工具"）：

- `src/mcp/lazy.ts`：新增 `LazyMcpManager`，启动时只读 `mcp-tools-cache.json`；
  工具首次调用时才连接对应 server，并发连接共享 Promise。
- `src/mcp/manager.ts`：新增 `ensureServerConnected(name)` 支持单台按需连接。
- `src/mcp/adapter.ts`：新增 `mcpToolsFromCache()`，从缓存元数据注册代理工具。
- 缓存键含 command/args/cwd 指纹，配置变更自动失效；坏缓存回退到连接枚举。
- 首次运行无缓存时连接一次建立缓存；`--mcp` 仍强制连接显示真实状态。

### 实测收益（真实模型）

| 路径 | 优化前 | 优化后 |
|---|---:|---:|
| 端到端单轮（缓存命中） | 5757 ms | **3279 ms**（-43%） |

### 验证

- 新增 8 条懒连接测试；全量 **284 → 292 条**（32 文件），四门禁全绿。
- 真实模型闭环：缓存启动（[mcp] 缓存就绪（按需连接））→ 模型看到缓存的 echo 工具
  → 调用触发按需连接 → 真实返回 `echo:hello`。
- `--mcp` 语义保持：强制连接后输出 `connected test-mcp 2 tools`，退出码不变。

---

## v0.11.0 — 2026-12-09 · 真实可用：新手体验 + 稳定性

**主题**：从"求职展示骨架"转向"真实可用"，先补每次使用都会碰到的体验与数据可靠性。

### 为什么做这些

用户目标升级为"真实可用的项目，对新手易上手"。实测发现端到端单轮 5757ms 中，
模型往返仅 855–1204ms——启动开销占约 80%；同时 REPL/TUI 无补全、无上下文可视化、
无首次引导，新手第一次使用无从下手。

### 新增（用户交互）

- **首次启动引导**：只在 TTY + 交互模式展示一次，含任务示例、/help、退出方式；
  版本化状态 `onboarding.json`，坏 JSON 不阻断启动。5 条测试。
- **输入补全与历史导航**：REPL 用 readline completer，TUI 用共享纯函数
  `completeCommand` / `navigateHistory` / `pushHistory`，支持 Tab 补命令与上下箭头翻历史。
  11 条测试。
- **/context 命令**：显示消息数、工具/Skills/MCP 数、真实 token 用量、距自动压缩余量。
  token 来自 provider 的 usage_reported，**不用字符数估算**。7 条测试。

### 修复（数据可靠性，FIX-019）

- **硬杀半行导致后续所有记录损坏**：原 `appendFileSync` 直接追加，
  进程被杀留下的无换行半行会把下一条好行拼坏。
  新增 `src/jsonl.ts` 的 `ensureTrailingNewline`，统一修复事件日志、消息、费用台账三条链路。
  3 条回归测试覆盖。

### 性能基准（真实模型，非 mock）

`node scripts/benchmark.mjs 3`，真实 dashscope/deepseek-v4.1-flash-1017：

| 阶段 | 中位耗时 |
|---|---:|
| 裸 Node 启动 | 106 ms |
| --help（模块加载） | 1955 ms |
| --mcp（含 MCP 连接） | 4811 ms |
| 完整单轮（含模型往返 855–1204ms） | 5757 ms |

结论：MCP 连接约 2.8 秒是最大启动开销，但项目确实配置了 MCP 服务器。
懒连接属架构变更，未擅自实施，作为后续建议提出。

### 验证

- 全量 **257 → 284 条**（31 文件），四门禁全绿。
- 真实模型端到端：`/context` 正确显示 2,012 输入 token；`/cost` 正确；
  TTY 脚本 `scripts/verify-tty-real.mjs` 全项通过（真实 API 返回"收到"，run completed）。
- 硬杀半行回归：事件与台账两条链路均通过。

---

## v0.10.3 — 2026-12-07 · 真实模型验证与风险清零（QA-R6）

**主题**：按用户要求用真实模型验证，废弃编造的 mock 数据；清零 R5 遗留风险。

### 验证方式纠正

- 此前 TTY 探针使用 `fauxAssistantMessage("TTY 测试回答")`——属于为通过测试编造数据，已废弃。
- 改用真实模型 dashscope/deepseek-v4.1-flash-1017（定价截图对应模型），
  密钥从 `DASHSCOPE_API_KEY` 读取，不写入文件。
- 固化为可重复脚本 `scripts/verify-tty-real.mjs`。

### 验证结果

- 真实模型费用：`in=1964 out=3 cost=¥0.003952 (busy)`，独立核算一致。
- 真实模型 TTY：真实 API 返回"收到"，`usage in=54 out=24`，run completed；
  `/exit` 真正退出；新会话无重复历史；状态栏费用显示；台账落盘 1 条。
- 证据：`test-artifacts/EV-R6-REAL-COST.txt`、`EV-R6-REAL-TTY.txt`。

### 风险清零

- **历史台账**：用户真实 `~/.minipi/` 下无 costs.jsonl（功能刚上线），无旧口径数据。
  另加防御：`CostSummary.legacyRuns` 检测缺 `inputTokens` 的旧记录，`/cost` 与 TUI 状态栏
  明确警示"旧口径金额不可信"，不静默给出错误总额。
- **TUI TTY 阻塞**：已用伪 TTY 流 + 真实模型解除，不再是 BLOCKED。
- **Git 推送**：已成功推送。

### 测试

- 新增 1 条 legacy 检测测试；全量 **256 → 257 条**，四门禁全绿。
- TEST_SELF_CHECK.md 结论从 PASS WITH RISKS 改为 PASS。

---

## v0.10.2 — 2026-12-07 · 修复费用低估（QA-R5）

**主题**：资深测试专项发现 P0 资金缺陷——费用最多低估约 82%。

### 缺陷

- **BUG-R5-001 / FIX-018**：`calculateCost()` 误认为 SDK 的 `input` 包含 `cacheRead`，
  按 `input − cacheRead` 计费。用 383 条真实 usage 样本反推验证：
  `totalTokens = input + output + cacheRead + cacheWrite`，四项并列，假设错误。
  真实场景 `cacheRead > input` 时普通输入费用被抹成 0。

### 修复

- `billableInput = input`，不减 cacheRead；cacheRead 按缓存单价单独计。
- cacheWrite 按普通输入价单独计，但不并入输入 token 统计。
- `CostBreakdown` 新增 `inputTokens` / `cacheWriteCost`；
  `ledger.summary().inputTokens` 改为直接累加原始 input，避免重复计算。

### 测试有效性

- 基线 253 条测试全过却漏检——原用例"缓存命中从总量扣除"与错误实现互相印证，
  属于"测试验证了错误预期"。
- 新增 2 条 P0 费用回归 + 2 条 event-mapper 缓存映射测试（此前该链路零覆盖）。
- 全量 **253 → 257 条**，四门禁全绿；`src/cost` 语句覆盖 100%。

### 说明

- QA-R5 报告见 `TEST_SELF_CHECK.md`；计划与证据见 `test-artifacts/TEST_PLAN_R5.md`、
  `EV-R5-BUG001-BEFORE/AFTER.txt`。
- 修复前写入的历史 `costs.jsonl` 金额基于错误口径，不可信。

---

## v0.10.1 — 2026-12-07 · TUI 实测缺陷修复

**主题**：用户实测 `minipi --tui --mock` 暴露的三处缺陷，一次性从架构层修复。

### 修复

1. **新会话刷 40 行"没有可展示文本"**：`renderHistory([])` 的提示被当成历史，
   且 App 在 useEffect 订阅导致重渲染时重复 push。改为 `historyLines()` 对空历史返回空数组。
2. **`/exit` 后仍能输入**：`requestExit` 缺少 `instance.unmount()`。
   抽出 `createExitHandler()`，顺序为标记 → unmount → 宿主回调，可测试。
3. **费用仍显示 0**：TUI 绕过 CLI 的 `render()`，费用落盘逻辑藏在其中。
   抽出 `src/cost/recorder.ts` 的 `recordUsage()`，两个宿主共用。

### 架构调整

- `runTui` 成为唯一事件订阅点，App 改为纯受控组件（仅持有输入框与 pending）。
  业务逻辑不再依赖 React 生命周期——这是三个缺陷的共同根源。

### 验证

- 新增 14 条测试（TUI 11、recorder 3），全量 **246 → 253 条**，四门禁全绿。
- 记录为 FIX-017。

---

## v0.10.0 — 2026-12-07 · 全屏 TUI 与费用管理

**主题**：Ink 全屏界面 + 按真实定价记录每次 run 的 token 与费用。

### 新增

- **费用计算** `src/cost/pricing.ts`：DeepSeek-V4.1-Flash-1017 闲忙定价表
  （闲 1/4/0.02，忙 2/8/0.04 元每百万 token），按事件时戳换算东八区判闲忙。
  缓存命中从输入总量扣除后按缓存单价计；未定价模型显示"未定价"而非 0 元。
- **费用台账** `src/cost/ledger.ts`：append-only `~/.minipi/costs.jsonl`，
  支持按会话过滤、累计汇总、坏行容错。
- **缓存数据链**：`Usage` 增加 cacheRead/cacheWrite；event-mapper 从 SDK 读取这两个字段，
  此前被丢弃。runtime 汇总到 `usage_reported`。
- **全屏 TUI** `src/tui/`：`--tui` 开关，Ink + React 实现滚动对话区、审批条、
  底部状态栏（模型/模式/累计费用/token）。事件驱动重绘，流式 delta 合并成一行。
  非 TTY 自动回退 REPL。slash 命令与业务逻辑完全复用，零重复实现。
- `/cost` 与 `/cost all` 斜杠命令；终端 usage 行显示本次费用。

### 修复

- 普通启动分支未赋值 `sessionId`，导致费用台账与消息落盘记为会话空串——
  与 FIX-015 同类，一并修复。

### 验证

- 新增 34 条测试（费用 12、台账 6、TUI 7、命令 3 等），全量 **218 → 246 条**，
  27 个文件全过；四门禁全绿。
- 端到端：mock run 显示"未定价"，台账正确落盘且 `sessionId` 非空；`/cost` 可读汇总；
  非 TTY 下 `--tui` 自动回退 REPL。
- 闲忙边界 21:59 / 22:00 / 07:59 / 08:00 全覆盖。

### 文档

- ADR-002 标记被 ADR-009 取代；新增 ADR-009（TUI）与 ADR-010（计费口径）。
- 更新架构设计、使用指南、README、评估中心中关于"不做 TUI / 不做成本估算"的旧表述。

---

## v0.9.9 — 2026-12-07 · 时序图补全数据流

**主题**：在面试指南的"一次 run 的数据流"章节加入 UML 时序图。

### 变更

- `docs/项目架构与面试指南.html`：
  - 新增 8 条生命线的时序图（用户 / REPL / Runtime / Pi Agent / Provider /
    权限闸门 / 工具 / 事件日志），覆盖 run_start → 轮次循环 → 权限闸门 →
    工具执行 → usage_reported → run_end 的完整交互次序；
  - 区分四类箭头：调用、返回、产品级事件、权限路径；
  - 标注四个读图要点：同步落盘、tool_start 语义、被拒无 tool_end、终态去重；
  - 原步骤列表保留为"步骤说明"，图在上、文字在下。

### 依据

时序图箭头顺序来自 `src/pi/runtime.ts` 的真实调用：
`emit()` 先 `session.recordEvent()` 落盘再通知订阅者；
`beforeToolCall()` 调 `permissions.check()` 并在 ask 时等待审批；
`finishRun()` 用 `runEndEmitted` 去重。

---

## v0.9.8 — 2026-12-06 · 架构与面试指南页面

**主题**：把架构、数据流转与面试问答做成单文件离线 HTML，便于复习与讲解。

### 新增

- `docs/项目架构与面试指南.html`：13 个章节——项目定位、分层架构、五个槽位、
  一次 run 的数据流、事件模型、权限与工具状态、会话与恢复、评估体系、
  扩展机制、质量与故障、关键取舍、12 组可展开面试问答、速查表。
  - 单文件、无外部依赖、浅色主题、侧边导航随滚动高亮；
  - 所有数字来自当前源码与实测：47 源文件 / 5818 行、218 测试、12 类事件、15 条修复记录。
- README 顶部加入面试入口。

### 说明

- 页面如实记录版本不一致（`--version` 仍为 0.1.0，CHANGELOG 到 v0.9.7），
  并作为面试问答的一条——体现不隐瞒已知问题的态度。
- 未改任何业务代码，不影响测试门禁。

---

## v0.9.7 — 2026-12-06 · 多个会话时让用户选择

**主题**：`continue` 不再静默猜"最近修改"，有歧义时列出候选让用户选。

### 新增

- `SessionManager.listForCwd(cwd, excludeId)`：列出当前目录所有有内容会话。
- `src/cli/session-choice.ts`：
  - `renderSessionChoices()`：用 title（首条用户消息）作可辨识标签；
  - `parseSessionChoice()`：空输入选第一个、数字选对应项；
  - `readOneLine()`：启动阶段一次性读行，读完关闭，避免与 REPL 争抢 stdin。
- 11 条选择逻辑测试。

### 修复

- **静默恢复错会话**："最近修改"常是无关的测试会话，而非用户想接续的实质工作。
  改为 0 个候选新建、1 个直接恢复、多个列出候选。
- **`sessionId` 未赋值**：`continue` 恢复分支未把 id 指向被恢复会话，
  导致后续消息写到新会话。v0.9.5 引入的既有缺陷，一并修复。

### 验证

- 端到端：三个会话目录下输入 `2`，恢复冒泡排序会话（16 msgs）并展示完整历史。
- 全量 **207 → 218 条**，四门禁全绿。

---

## v0.9.6 — 2026-12-06 · 恢复会话时展示历史对话

**主题**：`minipi continue` 进入对话后能看到之前的完整交流。

### 新增

- `src/cli/history.ts`：`messageText()` 与 `renderHistory()` 纯函数。
  只展示 user/assistant 的文本块，过滤工具调用与工具结果，避免刷屏。
- 启动恢复与 `/continue`、`/resume` 均输出历史对话。

### 修复

- **启动期 continue 命中空会话**：用户启动后直接退出会留下只有 header 的会话，
  它修改时间最新。改用 `previousForCwd()` 跳过。记录为 FIX-013。

### 验证

- 新增 7 条历史渲染测试；全量 **200 → 207 条**，四门禁全绿。
- 端到端在 16/4/0 条消息三个会话的目录中验证：跳过空会话，
  恢复 4 条消息会话并输出完整历史文本。

---

## v0.9.5 — 2026-12-06 · 新增 continue 接续上一段对话

**主题**：新开终端窗口后用一个短命令接回上一段对话。

### 新增

- 启动别名 `minipi continue`（等价 `--continue`），帮助文本同步。
- 斜杠命令 `/continue`：恢复当前工作目录最近一次有内容的会话。
- `SessionManager.previousForCwd(cwd, excludeId)`：排除当前会话、要求至少一条消息。

### 修复

- **`/new` 后 `/continue` 接回空会话**：`latestForCwd` 按修改时间倒序，
  新会话总排第一。新增 `previousForCwd` 专门解决会话内恢复的语义差异。
  记录为 FIX-012。

### 验证

- 新增 5 条测试（`/continue` 3 条、`previousForCwd` 1 条、help 参数 1 条）。
- 端到端：`minipi continue` 恢复最近有内容的会话；`/new` → `/continue`
  接回 4 条消息的历史会话而非空会话。
- `docs/从零开始使用.md` 新增"接上上一段对话"章节。

---

## v0.9.4 — 2026-12-06 · 修复 Windows 代码页导致的命令路径乱码

**主题**：`chcp 65001` 后 `minipi` 启动报 `Cannot find module`——批处理编码陷阱。

### 根因

`minipi.cmd` 曾以 GB2312 编码写入，且内含中文项目路径。
Windows 的 `.cmd` 按当前控制台代码页解码：GBK 下正确，切到 UTF-8 后中文路径变乱码，
Node 收到损坏路径。项目代码无缺陷。

### 修法

- `.cmd` / `.ps1` 改为**纯 ASCII + CRLF**，只写 node.exe 绝对路径与 runner 路径；
- 中文路径移到 UTF-8 的 `minipi-runner.cjs`，由 Node 读取，与代码页无关；
- 三个文件备份到 `scripts/windows-shims/`，换机器可复用；
- `docs/从零开始使用.md` 补充"Windows 中文路径 + 代码页陷阱"章节；
- `docs/修复文档.md` 记为 FIX-011。

### 验证

- 干净 PATH（无 node）+ UTF-8 代码页：`minipi --version` 与 `--help` 中文均正常；
- 含中文路径的 `测试/` 目录跑 mock 任务：`[completed] 13 product events`。

---

## v0.9.3 — 2026-12-06 · 全局命令启用说明

**主题**：让用户像启动 Claude Code 那样，在终端输入 `minipi` 直接进入对话。

### 诊断

`package.json` 已声明 `bin.minipi`，但从未执行全局链接，`command -v minipi` 找不到命令。
这不是代码缺陷，是安装步骤缺失。

### 变更

- 已在本机执行 `npm link`，生成 `minipi` / `minipi.cmd` / `minipi.ps1`，
  npm 全局目录已在 PATH 中，任意目录可直接调用。
- `docs/从零开始使用.md`：新增"启用 minipi 命令"章节（作用范围、重做时机、撤销、
  Windows 注意），全文命令改为 `minipi`；补充工作目录规则
  （`process.cwd()` 决定权限根与文件操作范围，与 Claude Code 一致）。
- `README.md`：快速开始加入 `npm link`，说明 `minipi` 无参数即进入交互对话。

### 验证

- 从 `/tmp` 执行 `minipi --version` / `--help` 正常；
- `minipi` 无参数进入交互模式，退出码 0；
- 工作目录绑定由 `src/cli/index.ts` 的 `projectRoot = process.cwd()` 确认。

---

## v0.9.2 — 2026-12-06 · 零基础上手指南

**主题**：让完全不了解系统的人能像使用 Claude Code / Codex 那样上手。

### 变更

- `src/cli/index.ts`：新增 `--help` / `-h`。此前输入 `--help` 会直接进入交互模式
  （因为无 `-p` 即 REPL），这是零基础用户的第一道门槛。
- 帮助文本提取到 `src/cli/usage.ts`，与参数解析同处源码，避免 README 漂移。
- `tests/usage.test.ts` 5 条：锁住"帮助覆盖全部已实现参数"的不变式。

### 新增

- `docs/从零开始使用.md`：
  - 系统定位与和 Claude Code / Codex 的异同
  - 5 分钟无密钥上手（Node ≥ 22、安装、第一次对话）
  - 交互模式与一次性模式、斜杠命令速查
  - 真实任务示例（读代码 / 搜索 / 改代码 / 跑测试 / 回看执行）
  - 真实模型接入与配置优先级、权限与安全三件事、故障排查表、能力边界
- README 顶部加入新手入口。

### 验证

- 测试 **191 → 196 条**，22 个文件全过；四门禁全绿。
- 实测：`--help`/`-h` 退出码 0 且不创建会话；`-p --mock` 完成态退出码 0；
  帮助列出的 21 个参数全部在 index.ts 实现。

---

## v0.9.1 — 2026-12-06 · 求职材料套件

**主题**：把三阶段成果串成可演示、可讲解、可验证的证据链。不加功能。

### 新增

- `demo/run-demo.mjs`：一条命令跑完整链路（mock 模式，无需 API key）。
  演示会话创建、事件落盘、`/trace`、`/metrics`、`/sessions`、原始数据核验。
- `demo/README.md`：五分钟逐段讲解脚本，含常见追问速查表。
- `docs/架构设计文档.md`：分层、五槽位、执行链路、12 类事件模型、存储与安全边界。
- `docs/技术决策记录.md`：8 条 ADR，含"循环归属"、"不做多 Agent/SQLite/成本估算"的判断。
- `docs/性能与可靠性报告.md`：实测门禁、覆盖率、稳定性、场景矩阵、3 项 NOT RUN。
- `test-artifacts/EV-DEMO.txt`、`EV-FINAL-*`：演示与最终门禁证据。

### 修复

- `eslint.config.js`：为 `demo/**/*.mjs` 声明 Node globals——
  Demo 脚本引入后 `console` 被 lint 判为未定义，门禁回归。已修复并复验全绿。

### 实测数据

- 191 条测试 / 21 文件全过；四门禁全绿。
- 覆盖率：语句 78.43%、分支 65.92%、函数 82.79%、行 80.84%
  （较 12-05 的 72.14/54.98/77.58/75.26 提升）。
- 真实链路稳定性历史数据 1/3 成功（provider 超时，非代码问题）——如实保留。

### 原则

所有材料只用已验证事实。未测项写 NOT RUN，不编造性能数据、不冒充已实现能力。

---

## v0.9.0 — 2026-12-06 · 阶段三：Agent 评估中心

**主题**：从事件日志计算指标，用数据集做版本回归。三阶段路线图收官。

### 新增

- `src/evaluation/metrics.ts`：按 run 分组计算成功率、工具失败/拒绝率、token、耗时、
  轮数、告警数；`compareMetrics()` 输出版本差异。
- `src/evaluation/dataset.ts`：JSONL 数据集、`judgeCase()` / `runDataset()` /
  `compareReports()`；runner 通过注入 run 函数与模型解耦。
- `src/evaluation/cli.ts`：`--eval` / `--compare` 的装配层。
- `/metrics` 命令：交互模式查看当前会话指标。
- `docs/Agent评估中心.md`。

### 修复

- **runId 恒为 `pi-run` 导致多 run 事件被去重误杀**：阶段一的确定性 eventId
  与"每次 prompt 重置 sequence"冲突，第二个 run 的事件 id 与第一个完全相同。
  改为每次 `prompt()` 用 uuidv7 生成唯一 `currentRunId`。

### 验证

- 测试 **177 → 191 条**（+14），21 个文件全过；四门禁全绿。
- 端到端真实模型：两个 case 均 completed，passRate 100%，
  in=928/out=414，平均 2365ms。
- `--compare`：`pass rate: 50.0% → 100.0%`，用例级变化正确输出。
- 证据：`test-artifacts/qa-eval-tmp/report.json`、`report-real.json`。

### 边界

- `warnings` 不等于重试率——当前 notice 发出点是"模型无文本"告警，非重试计数。
- 数据集判定只支持文本包含与终态；无 LLM-as-judge。
- 成本（Cost per Task）未实现——Provider 不返回价格，不估算。

---

## v0.8.2 — 2026-12-06 · 阶段二收尾：工具状态分离与取消传播

**两次提交**：`a2424a5` 工具授权与执行状态分离；本次 SIGINT 取消传播。

### 新增

- 事件 `tool_approved` / `tool_rejected`：授权与执行分离。
  Approve 只代表"允许执行"，不代表已执行或成功；被拒调用不产生 `tool_end`。
- `validateToolSequence()`：校验四态不变量。
- REPL SIGINT：运行中 Ctrl+C 调 `runtime.abort()`，空闲时退出循环。
- `docs/工具状态与取消传播.md`。

### 修复

- **终态重复风险**：`agent_end` 与 `prompt()` 尾部都可能发 `run_end`。
  新增 `finishRun()` 统一去重，abort 幂等。
- **终态顺序错误**：原 `agent_end` 提前发 `run_end`，导致它出现在
  `notice` / `usage_reported` 之前。改由 `prompt()` 尾部统一发，
  终态永远是最后一个事件。
- **等待输入时 Ctrl+C 的行仍被执行**：`readLine` 返回后立即检查 `exitRequested` 并丢弃。

### 关键事实

Pi 在 `beforeToolCall` 之前就发 `tool_execution_start`，
所以实测顺序为 `tool_start → tool_approved → tool_end`。
`tool_start` 语义是"准备调用"，不是"已获授权"——靠事件语义区分，不靠顺序。

### 验证

- 测试 **164 → 166 条**，四门禁全绿。
- 端到端 abort：两次 abort 仅 1 个 `run_end`；status=aborted；
  事件顺序 `notice → usage_reported → run_end`；落盘 1 个终态。
- 证据：`test-artifacts/EV-TOOL-STATE.txt`。

### 边界

abort 不回滚已产生的外部副作用；Checkpoint 只覆盖显式声明的编辑路径。

---

## v0.8.1 — 2026-12-06 · 阶段二首块：人工审批回调

**主题**：让 REPL 从"能聊天"变成"能干活"——交互模式下 ASK 不再被拒。
**两次提交**：`12dfacd` 协议与 runtime 集成；本次 REPL 交互与文档。

### 新增

- `src/permissions/approval.ts`：`ApprovalRequest` / `ApprovalDecision`（once/always/reject）
  / `Approver` / `resolveApproval()` 纯函数 / `parseApproval()`。
- `docs/人工审批回调.md`：协议、执行链路、安全不变式、边界。
- `tests/approval.test.ts` 9 条 + REPL 审批交互 3 条。

### 变更

- `src/pi/runtime.ts`：`approve` 选项与 `setApprover()`；`beforeToolCall` 在 ask 时等待审批，
  `always` 写入 `PermissionManager.remember()`。
- `src/cli/repl.ts`：`createApprover()` 复用 REPL 输入队列，不新开 readline。
- 终端提示：`[审批] write {...}` + `[y] 允许一次 [l] 永久允许 [n] 拒绝`。

### 安全不变式

- **静态 deny 不可被人工覆盖**（`resolveApproval` 测试锁住）。
- 输入关闭 / 无法解析一律 `reject`。
- `always` 只按工具名记忆，不按参数；静态路径校验仍每次执行。

### 验证

- 测试 **155 → 159 条**，四门禁全绿。
- 端到端拒绝：`n` → `Permission denied: user rejected`，文件未创建，主循环 completed。
- 端到端批准：`y` → `approved.txt` 被创建，内容 `ok`。
- 证据：`test-artifacts/EV-APPROVE-E2E.txt`、`EV-APPROVE-YES.txt`。

### 边界

未实现 modify input / inject context / retry 单节点；plan 模式写操作在静态闸门即被拒。

---

## v0.8.0 — 2026-12-06 · 阶段一：执行链路可观测

**主题**：把已有的产品级事件从"内存里流过"变成"可持久化的工程数据"。
**来源**：与 ChatGPT 讨论"参考 Claude Code 做求职项目"后，收敛出的三阶段方案第一阶段。
**原则**：不照搬"自研 Agent Loop"——本项目核心决策仍是"循环属于 Pi，策略属于我们"。

### 变更（三次小步提交）

1. `5f16415` 事件契约补关联字段：`eventId`（确定性 `${runId}:${sequence}`）、
   `sessionId`、`parentEventId`，构成 run → turn → message/tool 四级链路。
2. `c86582c` 事件独立落盘：`SessionStorage.appendEvent/loadEvents`、
   `SessionManager.recordEvent/readEvents`、`runtime.emit` 同步落盘。
   **关键坑**：`setTitle()` 会原子重写消息文件，事件必须写独立文件，否则被静默抹掉。
3. 本次：`/trace [filter]` 命令，支持 all/llm/tool/agent/error 过滤。

### 新增

- `src/cli/trace.ts`：`formatTrace()` / `renderTrace()` 纯函数。
- `docs/执行链路追踪.md`：设计来源、独立文件理由、边界。
- 测试：事件契约 5 + 事件存储 8 + trace 8 = 21 条。

### 验证

- 测试 **125 → 146 条**，17 个文件全过；四门禁全绿。
- 端到端落盘：一次 run 写出 13 条事件，`turn_start.parentEventId = pi-run:0`。
- 端到端 `/trace tool`：正确回放 `ls` 的 start/end 与耗时。

### 边界

- 事件只从当前会话读取；跨会话查询未实现。
- Replay（从事件恢复执行）未实现——落盘是前提不是全部，恢复涉及外部副作用保护。
- `message_delta` 高频落盘的 IO 开销，长会话需评估。

---

## v0.7.0 — 2026-12-06 · 交互式 REPL 与斜杠命令

**主题**：解决"终端每次输入都是新对话"的基础体验缺陷。
**用户决策纠正**：此前移除全屏 TUI；现明确基础体验必须做，但采用 REPL 而非全屏渲染。

### 新增

- `src/cli/repl.ts`：交互式会话循环。用 readline 事件队列兼容 TTY 与管道输入；
  同一 runtime 反复 prompt，上下文跨轮延续；订阅只注册一次。
- `src/cli/slash.ts`：11 条斜杠命令（`/help /new /clear /resume /sessions /model
  /skills /mcp /compact /status /exit`）。解析为纯函数，副作用通过 `SlashDeps` 注入。
- `docs/交互模式与斜杠命令.md`：方案取舍、结构、边界。
- `tests/slash.test.ts` 15 条、`tests/repl.test.ts` 8 条。

### 变更

- `src/cli/index.ts`：无 `-p` 参数改为进入交互模式（此前用固定 prompt 跑一次就退出）；
  一次性模式行为保持不变。
- `src/pi/runtime.ts`：新增 `compactNow()` / `messageCount` / `setModel()` 供命令调用。
- README/TINY/CONTRACT_NOTES/实施文档：区分"全屏渲染 TUI 仍不做"与"交互 REPL 已做"。

### 验证

- 测试 **102 → 125 条**，四门禁全绿。
- 端到端斜杠命令：`/help` `/status` `/exit` 正常输出并退出。
- 真实模型多轮上下文：第一轮"收到"，第二轮正确回答"张三"——证明第二轮记住了第一轮。
- 证据：`test-artifacts/EV-REPL-E2E.txt`、`EV-REPL-CONTEXT.txt`。

### 边界

- 非 TTY 管道下 readline 回显输入会与程序输出交错；真实 TTY 无此问题。
- 交互模式未接人工审批回调，ASK 仍被拒——这是下一步最值得做的功能。

---

## v0.6.2 — 2026-12-05 · 安全闭环收尾：bash 越界读

**主题**：补齐 FIX-009 的另一半——堵住 bash 白名单的越界读（QA 风险 R5）。
**修复记录**：`docs/修复文档.md` FIX-010

### 修复

- `cat/head/tail/wc/grep/find/ls` 在 SAFE 白名单里能读任意文件，
  但 `classify()` 只做动词前缀匹配、不解析路径参数，
  `cat ../../etc/passwd` 曾直接放行——绕过 `read/grep/find/ls` 的路径守卫。
- 新增 `findOutsidePath()`：按 `&& ; |` 分段提取路径参数，
  复用 `resolveWorkspacePath()` 校验；`check()` 在 `safe` 放行前先过此守卫。
- 保守策略：`-n 5` 等带值选项跳过；含 shell 变量/通配符的参数不在权限层误拒。

### 变更

- `tests/pi-harness.test.ts` 新增 2 条回归（6 种越界命令 + 合法命令 + 边界）。
- QA 报告 R5 关闭。

### 验证

- 测试 **100 → 102 条**，四门禁全绿。
- 真实 CLI：模型尝试相对与绝对两种越界路径，均被拒绝；
  `classify()` 仍返回 `safe`，`check()` 返回 `deny`——分级与路径校验分属两层。

---

## v0.6.1 — 2026-12-05 · usage 真实化与事件映射可测化

**主题**：消除两处面试硬伤——usage 硬编码 0、Agent 事件核心无测试。
**来源**：基于覆盖率报告（runtime.ts 仅 10%）与 QA 遗留项的定向优化。

### 修复

- `usage_reported` 事件此前写死 `inputTokens: 0 / outputTokens: 0 / toolCalls: 0 / durationMs: 0`。
  现从 `message_end` 的 assistant 消息累积真实 token、从 `tool_execution_end` 累计调用数、用 run 起止时间算墙钟耗时。
  CLI 新增 `[usage] in=... out=... tools=... ...ms` 输出使其可观测。

### 新增

- `src/pi/event-mapper.ts`：把 Pi 事件 → 产品事件的映射提取为纯函数 + 显式 `MapperState`，
  runtime 保留薄编排层。此举使核心映射逻辑脱离 Agent 循环可测。
- `tests/event-mapper.test.ts`：15 条测试，覆盖流式增量、新消息变短（FIX-001）、
  toolResult 不误报（FIX-003）、错误终态（FIX-004）、usage 累积、工具调用计数。

### 验证

- 测试 **85 → 100 条**，全绿；四门禁全绿。
- 覆盖率：行 75.26% → **78.36%**，分支 54.98% → **60.11%**；
  `event-mapper.ts` 行覆盖 **97.87%**。
- 真实模型端到端：`[usage] in=34 out=57 tools=0 1650ms`；
  mock 模式也读到 provider 返回的 usage（`in=3067 out=14`）。

### 边界说明

- `runtime.ts` 覆盖率显示 0% 是度量口径问题：其核心逻辑已移至 event-mapper 并被测试，
  runtime 只剩构造与状态同步的薄编排，不由单测直接实例化。

---

## v0.6.0 — 2026-12-05 · 自动压缩摘要（LLM + 降级）

**主题**：槽位 2（上下文投影）从占位摘要升级为真实 LLM 摘要。
**用户选择与取舍**：LLM 摘要 + 自动触发（放弃规则式 + 手动触发方案）。

### 新增

- `src/features/compaction.ts`：纯函数压缩器——阈值判断、文本提取、
  24K 字符尾部裁剪、LLM 摘要合成、失败降级。
- `tests/compaction.test.ts`：8 条确定性测试。
- `docs/自动压缩摘要.md`：结构、取舍、边界与面试话术。

### 变更

- `src/pi/runtime.ts`：槽位 2 调用压缩器；新增 `summarizer` / `compactAboveTokens`
  / `keepRecentMessages` / `onCompaction` 注入点（runtime 不依赖模型层）。
- `src/cli/index.ts`：注入 `models.completeSimple` 摘要器与 `[compact]` 日志。
- 配置中原有的 `context.compactAboveTokens` / `keepRecentMessages` **首次接通 runtime**。
- README/TINY/CONTRACT_NOTES/实施文档同步"自动压缩摘要已实现"。

### 验证

- 测试 **77 → 85 条**，全绿；四门禁全绿。
- 真实 LLM 端到端：208 条消息长会话触发 `[compact] LLM summary of 208 messages`。
- 降级路径：provider 返回空文本时输出占位摘要，主循环仍 `[completed]`——
  两次实测结果不同，印证了降级设计的价值。

---

## v0.5.2 — 2026-12-05 · 安全修复：输出重定向绕过闸门

**主题**：修复权限分级的前缀匹配缺陷，该缺陷由审查模型主动报告。
**修复记录**：`docs/修复文档.md` FIX-009

### 修复

- `echo x > file`、`cat a >> b` 等输出重定向命令曾被 `SAFE` 正则误判为 `safe`，
  在 headless 下绕过非只读闸门直接写入。
  `classifySegment()` 现把重定向检查放在 SAFE 动词匹配之前，段内出现 `>` 一律 `write`。

### 变更

- `tests/pi-harness.test.ts` 新增 1 条回归（7 断言），覆盖 `>`、`>>`、
  管道分段与复合命令。测试总数 **76 → 77**。

### 验证

- 修复前新测试失败（`expected 'safe' to be 'write'`），证明断言有效；
  修复后 13/13 通过，全量 77/77，四门禁全绿。
- 证据：`test-artifacts/EV-REDIRECT-BEFORE.txt`、`EV-REDIRECT-TEST-BEFORE.txt`、`EV-REDIRECT-TEST-AFTER.txt`。

---

## v0.5.1 — 2026-12-05 · QA 修复：包元数据身份同步

**主题**：系统化 QA 测试（QA-2026-12-05-R1）发现并修复唯一 P2 缺陷。
**修复记录**：`docs/修复文档.md` FIX-008

### 修复

- BUG-001：`package.json` 的 `name` / `bin` / `description` 残留 `tinycode` 与旧定位描述。
  改为 `minimal-pi-harness` / `minipi` / Pi SDK 策略层表述；
  `package-lock.json` 用 `npm install --package-lock-only` 同步。

### 变更

- 新增 `tests/metadata.test.ts` 4 条回归测试，锁住 name/bin/description 与 lock 一致性。
- 测试报告与证据：`TEST_SELF_CHECK.md`、`QA_PROJECT_CONTEXT.md`、`test-artifacts/`。

### 验证

- 全量测试 **72 → 76 条**，四门禁全绿；CLI `--version` / `--mcp` 冒烟正常。
- QA 结论由 R1 的 PASS WITH RISKS（含 P2 BUG）更新为 R2 的 PASS WITH RISKS（仅剩外部 provider 风险）。

---

## v0.5.0 — 2026-12-04 · MCP stdio 接入

**主题**：接入 Model Context Protocol，外部工具服务器作为可隔离的独立进程进入统一工具注册表。
**提交**：`0f577bb feat：实现 MCP stdio 接入与故障隔离`

### 新增

- 运行时依赖 `@modelcontextprotocol/sdk@1.32.2`（项目首个非 Pi/zod 依赖）。
  理由：MCP 是开放协议，自研 JSON-RPC 握手与 stdio 帧解析不划算；
  官方 SDK 提供 `StdioClientTransport` 与 `Client`，本项目聚焦故障隔离与工具适配。
- `src/mcp/schema.ts`：zod 配置契约。字段 `command`（必填）、`args`、`env`、
  `cwd`、`timeoutMs`（正整数 ≤ 120000，默认 10000）。v1 只支持 stdio，不支持 HTTP/SSE。
- `src/mcp/client.ts`：单连接五态状态机 `idle → connecting → connected | error → closed`。
  `Promise.race` 有界握手，定时器 `.unref()` 不拖住事件循环；
  所有异常降级为状态，不外抛。
- `src/mcp/manager.ts`：并行 `startAll` 与 `shutdown`、工具缓存、状态快照 `statuses()`。
  因客户端内部消化异常，`Promise.all` 结构上不会因单点失败而整体 reject。
- `src/mcp/adapter.ts`：MCP 工具 → 本项目 `AgentTool`。
  命名冲突时加 `<server>_` 前缀；双重冲突则跳过；外部工具一律标为非只读。
- `fixtures/mock-mcp/server.mjs`：确定性 mock stdio server，暴露 `echo` 与 `fail` 两工具。
- CLI 新增 `--mcp` 只读状态命令；正常退出前 `await mcp.shutdown()` 清理子进程。

### 变更

- `src/config/loader.ts`：`TinyConfig` 增加 `mcpServers` 字段。
- `README.md`、`TINY.md`、`docs/实施文档.md`、`docs/CONTRACT_NOTES.md`：
  依赖声明从"仅 Pi SDK 与 zod"更新为"+ MCP SDK"；
  MCP 从"待实现"移入"已实现"，待实现只剩自动压缩摘要与全屏 TUI。
- 文档索引新增 `docs/MCP接入.md`。

### 修复

- FIX-007：`--mcp` 在有服务器故障时仍返回退出码 0。
  根因是 `shutdown()` 在退出码判断前把 `error` 态覆盖为 `closed`；
  改为在 shutdown 前取状态快照。由 MCP-04 故障隔离用例发现。

### 验证

| 检查 | 结果 |
|---|---|
| `npm test` | **72 条通过**（新增 8 条 MCP 测试） |
| `npm run typecheck` / `lint` / `build` | 全绿 |
| 集成测试 | 真实 stdio 子进程握手、工具枚举、调用、isError 透传、不可达降级、shutdown |
| `--mcp` 实测 | `[mcp] 1/1 servers connected`，2 tools |
| 密钥与端点扫描 | 无风险 |

### 设计取舍（面试可讲）

> 核心不是协议本身，SDK 已经封装好。真正的工程判断是故障隔离：
> 把每条连接的所有异常降级为状态，让上层 `Promise.all` 在结构上不可能因单点失败整体崩溃。
> 一台服务器挂掉，harness 带着剩余工具照常工作。工具注入走统一注册表，
> 模型不需要知道工具来自内置还是外部。

---

## v0.4.0 — 2026-12-04 · 测试用例留存与实测问题修复

**主题**：8 条端到端用例留存；修复实测暴露的两处缺陷。
**提交**：`d74ba24 docs：留存测试用例并修复实测暴露的两处问题`

### 新增

- `docs/测试用例.md`：A 组零网络 4 条 + B 组真实模型 4 条，含首轮实测结果（7/8 通过）。

### 修复

- FIX-005：`TINY.md` 再次文档漂移（Skills 已实现仍列为未实现）。
  由模型在 Plan Mode 任务中自行发现——证明项目记忆注入生效。
- FIX-006：Plan Mode 下 `load_skill` 被误判为写操作。
  根因是 `isReadOnlyTool()` 只认七件内置工具；修复为装配时登记额外只读工具名。

### 验证

- 测试 62 → **64**；四门禁全绿；提交已推送。

---

## v0.3.0 — 2026-12-04 · Skills 渐进披露与稳定性验证

**主题**：上下文工程与真实链路可观测性。
**提交**：`fc241c7 feat：实现 Skills 渐进披露并完成真实链路稳定性验证`

### 新增

- `src/skills/loader.ts`、`registry.ts`：SKILL.md 发现、frontmatter 解析、
  `summaryText()` 索引、`load_skill` 工具（普通工具，不设特殊通路）。
- `skills/code-review/SKILL.md`：示例技能，随仓库提交。
- `docs/Skills渐进披露.md`、`docs/真实链路稳定性验证.md`。
- 配置新增 `timeoutMs` / `maxRetries`（提交 `57b6f54`），经 `ModelRegistry` 透传给 Pi `StreamOptions`。

### 验证

- 测试 54 → **62**；索引 112 字符 vs 正文 366 字符（节省 77%）。
- 稳定性：改前 3 次 1 成功，改后自测 3/3 但用户实测 2/2 失败——
  **结论修正为"配置改善部分场景，但不能消除 provider 间歇故障"**。

---

## v0.2.0 — 2026-12-04 · 项目改名与死代码清理

**主题**：身份统一与技术债清理。

### 新增

- `docs/Pi架构迁移清理报告.md`：8 文件 / 1691 行删除清单、五点"为什么用 Pi 更好"。

### 变更

- GitHub 仓库 `tinycode-pro` → `mosifu/minimal-pi-harness`；
  本地文件夹 `TinyCode_Building_TS/` → `minimal-pi-harness/`。
- 配置目录 `.tinycode/` → `.minipi/`；环境变量 `TINYCODE_*` → `MINIPI_*`；
  CLI 横幅、版本输出、mock 模型名同步改。
- 文档端点脱敏：专属 baseUrl 改为占位符，真实端点只留在本地被 gitignore 的配置。

### 修复

- 删除 Pi 迁移后未使用的 8 个文件：旧自研循环（1025 行）、旧注册表、
  旧 scriptedModel、旧契约、旧测试等，净减 1700 行。

### 验证

- 测试 70 → **54**（差额为已删的 16 条旧循环测试）；四门禁全绿。
- 公开仓库七项安全检查：无密钥、无密钥文件、无连接串、作者邮箱为 noreply。

---

## v0.1.0 — 2026-12-03 · 基础建设

- Pi SDK 架构迁移：Agent 持有循环，本项目挂五个策略槽位。
- 七件内置工具、权限闸门、Hooks、Plan Mode、Checkpoint。
- JSONL 会话持久化与恢复、真实百炼模型接入、mock 离线演示。
- 错误终态识别（FIX-004）、流式增量修复（FIX-001）、文档一致性修复（FIX-002）。
- 测试规模：70 条（清理旧循环前）。
