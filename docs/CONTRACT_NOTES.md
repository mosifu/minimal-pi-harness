# 契约对齐笔记（对照 pi-coding-agent Skill）

本文件记录本项目相对 Skill 要求的**对齐项、有意偏离项与未实现项**。
Skill 明确要求：限制必须写进仓库，而不是埋在对话里。

> **2026-12-04 架构迁移说明**：项目已切换到 Pi SDK 架构，循环由 Pi `Agent` 持有。
> 下表中标注「历史」的条目描述的是迁移前的自研循环实现，对应代码已删除；
> 保留记录是为了说明契约的来源，当前实现见 `src/pi/runtime.ts`。

## 1. 已对齐（每条都有可执行验证）

| Skill 要求 | 实现位置 | 验证 |
|---|---|---|
| 事件带单调 `sequence`，回放幂等（历史） | 原 `contracts/events.ts` + `kernel/loop.ts`，现 `pi/runtime.ts` 的 `emit()` | 原 `kernel.test.ts`，现 `pi-harness.test.ts` |
| 终止时上报 usage / 工具调用数 / 耗时 | `usage_reported` 事件 | "reports usage and tool-call count exactly once" |
| 预算在 Runtime 侧检查，Core 不检查（历史） | 原 `contracts/budget.ts` + `runAgent`；Pi 架构下由 `ModelRegistry.setMaxOutputTokens()` 承担输出上限 | 原三个 budget 测试已随旧循环删除 |
| 工具失败可见且不污染无关状态 | `runTool` 捕获后转为 `isError` 结果 | "turns a policy block into an error tool result" |
| 取消立即停止后续模型/工具工作 | 组合 `AbortSignal` 贯穿 stream 与 tool | "aborts without committing a partial assistant message" |
| 适配器不得抛异常；失败须带类型 | `StreamFn` 契约 + `readStream` 的 catch | "reports a provider error carried inside the stream" |
| 无进展即失败 | `no_progress` 守卫（按 trim 判断） | "treats whitespace-only output as no progress" |
| 工具白名单：未知工具拒绝执行 | `runTool` 的 `toolMap` 查找 | 内核测试的 unknown-tool 分支 |
| 工具结果视为不可信输入 | `afterToolCall` 钩子（M4 截断） | M4 补测 |

## 2. 有意偏离（附理由）

1. **`run_end` 合并了 run_completed / run_failed / run_cancelled**
   `status: completed | failed | aborted` 一一对应三种终态，消费者只 switch 一次。
   Skill 允许"equivalent to"，不要求逐字相同。

2. **没有 `human_input_requested` / `run_resumed`**
   编码代理的审批是**同步工具闸门**（M3 的 `beforeToolCall` 回调），不是挂起整个 run
   等待外部输入。引入 awaiting_human 状态会为不存在的产品需求付复杂度成本。

3. **没有 `partial` + `missingMaterial`**
   该字段服务于"资料不全也先给部分结论"的检索型 Agent。编码代理的产物是磁盘上的
   真实改动，没有"部分答案"这种可交付形态；失败一律显式 `failed` + 错误码。

4. **重试只发生在"零输出"阶段**
   已经向消费者发过 text_delta 再重试，会让 UI 和落盘日志出现重复文本。因此
   `read.error.retryable && text === "" && calls.length === 0` 才重试，否则立即失败。

## 3. 未实现（按优先级排期）

- **已实现**：Skills 渐进披露（2026-12-04）。系统提示词只放 `name: description`，
  正文由 `load_skill` 按需取回；详见 `docs/Skills渐进披露.md`。
- **已实现**：MCP stdio 接入（2026-12-04）。多服务器并行、故障降级为状态、工具注入统一注册表；
  详见 `docs/MCP接入.md`。
- **已实现**：自动压缩摘要（2026-12-05）。LLM 摘要 + 降级占位，纯函数 + 回调注入；
  详见 `docs/自动压缩摘要.md`。
- **低**：更多 provider、golden transcripts（真实运行录制 5–10 条事件转录回放）。
- **已移除**：全屏渲染 TUI（2026-12-05 用户决策）。
- **已实现**：交互式 REPL + 斜杠命令（2026-12-06）——解决"每次输入都是新对话"的基础体验缺陷；
  不引入 pi-tui 依赖，用 Node readline 实现；详见 `docs/交互模式与斜杠命令.md`。

> 2026-12-04 更新：原列在此处的 M5（JSONL 会话）与 M7（真实模型适配器）均已实现，
> 分别见 `src/session/` 与 `src/model/registry.ts`。保持本节与实际代码一致是硬要求——
> 参见 FIX-002：文档不一致会直接进入模型上下文。

## 4. 已知边界

- 路径守卫是策略检查，不是 OS 沙箱；它挡误操作，不挡拥有同等权限的恶意进程。
- token 估算为字符启发式（M4），不是真实分词器；用于预算判断，不用于计费。
- 工具并行执行时，`tool_end` 事件按完成顺序发出，而 `message_end` 按调用顺序发出。
  这是刻意的：UI 要实时性，落盘要确定性。
