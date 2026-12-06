# Minimal Pi Harness 项目约定

## 定位

一个用于学习与求职展示的终端编码智能体骨架。Pi SDK 持有 Agent 循环；本项目只实现策略层。

## 架构分界

- 循环、流式解析、工具调度、终止判断属于 Pi `Agent`，不要在本项目里重复实现。
- 本项目的五个策略槽位在 `src/pi/runtime.ts`：streamFn、transformContext、beforeToolCall、afterToolCall、subscribe。
- 产品层只消费产品级事件（带 sequence），不得直接处理 SDK 原始事件。

## 目录职责

- `src/pi/`：Pi 适配器。
- `src/contracts/`：类型契约。
- `src/tools/`：七件工具与路径守卫。
- `src/permissions/`：风险分类与四站闸门。
- `src/features/`：Hooks、Checkpoint、项目记忆。
- `src/model/`：模型注册表与 mock。

## 开发约定

- 注释一律中文；标识符与工具 description 保持英文。
- 每个模块必须配可复现测试；门禁顺序：typecheck → lint → test → build。
- 权限是策略检查，不是 OS 沙箱；文档与输出都必须如实声明这一边界。

## 已知边界

已实现：Pi 架构、七件工具、权限闸门、Hooks、Plan Mode、Checkpoint、
项目记忆、Skills 渐进披露、MCP stdio 接入、JSONL 会话与恢复、真实模型接入、
自动压缩摘要（LLM + 降级）。

已实现：交互式 REPL 多轮对话 + 斜杠命令。全屏渲染 TUI 仍不在目标内。
运行时依赖：Pi SDK、zod、MCP SDK；mock 模式无需 API key。
