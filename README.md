# Minimal Pi Harness

一个精简的终端编码智能体骨架（Coding Agent Harness）。由 Pi SDK 持有 Agent 循环，本项目负责挂接权限、上下文、扩展与可观测性策略。

命名含义：`minimal` 表示只做策略层、不重复实现循环；`pi` 点明技术栈；`harness` 表示这是骨架而非成品。

本项目用于学习与求职展示：所有模块都有明确边界、可复现测试与可讲述的取舍。

> **第一次使用？** 请先看 [`docs/从零开始使用.md`](docs/从零开始使用.md)——
> 从安装到像 Claude Code 那样完成一个真实任务，全程可复制执行。
> 或直接运行 `minipi --help` 查看全部命令。
>
> **准备面试？** 打开 [`docs/项目架构与面试指南.html`](docs/项目架构与面试指南.html)——
> 单文件离线页面，含架构分层、数据流、权限/事件/会话/评估、12 组问答与速查表。

## 它能做什么

- 接收一条提示词，驱动模型流式输出并调用工具。
- 提供全屏 TUI（`minipi --tui`）与普通 REPL 两种界面；状态栏实时显示 token 与费用。
- 按请求时刻自动判断闲忙，记录每次 run 的输入/输出/缓存 token 与费用，支持 `/cost` 查询。
- 内置七件工具：`read`、`write`、`edit`、`bash`、`grep`、`find`、`ls`。
- 执行前做风险分级与四站权限闸门；越界路径由符号链接感知的守卫拒绝。
- 记录产品级事件序列（带单调序号），可供 UI 与测试消费。
- 提供三个扩展点：Plan Mode、Hooks 生命周期、Checkpoint 回滚。

当前默认使用脚本化 mock 模型，无需 API key 即可完整演示；也支持接入真实大模型，密钥只从环境变量读取，见 `docs/接入真实模型.md`。

## 架构

```text
Pi Agent（SDK）
  └─ 轮次循环、流式解析、工具调度、终止判断
          ▲
          │ 五个策略槽位
本项目
  ├─ streamFn         模型适配器
  ├─ transformContext 上下文投影
  ├─ beforeToolCall   权限闸门 + PreToolUse + 快照
  ├─ afterToolCall    结果截断 + PostToolUse
  └─ subscribe        Pi 事件 → 产品级事件 + Stop 钩子
```

目录职责：

| 目录 | 职责 |
|---|---|
| `src/pi/` | Pi 适配器：工具转换与 runtime |
| `src/contracts/` | 事件、消息、工具、错误等类型契约 |
| `src/tools/` | 七件工具与路径守卫 |
| `src/permissions/` | 风险分类与权限闸门 |
| `src/features/` | Hooks 与 Checkpoint |
| `src/model/` | 模型注册表与 mock |
| `src/cli/` | 装配入口 |

## 快速开始

```bash
npm install
npm run build
npm link          # 启用全局 minipi 命令，只需一次

minipi --help
minipi --version
minipi -p "describe this project" --hooks
minipi -p "x" --plan
minipi --list-models
minipi --list-sessions
minipi -p "继续" --continue
```

`minipi` 不带参数即进入交互对话，等同 Claude Code 的启动方式。
未执行 `npm link` 时，可用 `node dist/cli/index.js` 替代任意 `minipi` 命令。

`--hooks` 会打印 `PreToolUse / PostToolUse / Stop` 的触发日志；`--plan` 进入只读模式，写操作会被闸门拒绝。

## 门禁

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

当前 284 条测试，全部离线可跑（31 个测试文件；分类明细以各测试文件为准）。
`npm run test:coverage` 输出 V8 覆盖率（当前行 78.36% / 分支 60.11% / 函数 79.78%）。

## 安全边界

权限系统是**审批层 + 工作区路径守卫**，不是操作系统沙箱：

- 文件工具执行双侧 realpath 规范化，阻止符号链接逃逸；
- shell 命令经过风险分类与审批流程，但**被批准的命令拥有与当前用户相同的权限**；
- 需要运行真正不可信的代码时，请使用容器或虚拟机等外部隔离。

## 文档

- `CHANGELOG.md`：按版本记录的新增 / 变更 / 修复 / 验证。
- `docs/实施文档.md`：实现契约、验收标准与待办排期。
- `docs/复刻与求职增强指南.md`：行业背景、面试叙事与扩展方向。
- `docs/CONTRACT_NOTES.md`：设计取舍记录。
- `docs/接入真实模型.md`：真实模型配置与故障排查。
- `docs/修复文档.md`：bug 的症状、根因、修复与验证记录。发现或解决 bug 时必须更新此文件。
- `docs/Pi架构迁移清理报告.md`：旧循环清理清单、验证结果与选择 Pi 框架的五点理由。
- `docs/面试预演自检1.md`：三个检查点的讲解与自测框架（架构分界 / 讲 bug / 讲取舍）。
- `docs/真实链路稳定性验证.md`：3 次真实模型调用的稳定性数据与判断方法。
- `docs/Skills渐进披露.md`：技能发现、索引注入与按需加载机制。
- `docs/测试用例.md`：8 条端到端用例与首轮实测结果。
- `docs/MCP接入.md`：stdio 多服务器并行、四道故障隔离防线与工具注入。
- `docs/自动压缩摘要.md`：LLM 摘要、降级路径与依赖倒置设计。
- `docs/交互模式与斜杠命令.md`：多轮会话循环与命令系统。
- `docs/执行链路追踪.md`：事件落盘、关联字段与 /trace 命令。
- `docs/人工审批回调.md`：权限闸门与 Human-in-the-loop。
- `docs/工具状态与取消传播.md`：Approve ≠ Completed 与 SIGINT 处理。
- `docs/Agent评估中心.md`：指标口径、数据集回归与版本对比。
- `docs/从零开始使用.md`：零基础上手指南，从安装到完成真实任务。

**求职材料**（按阅读顺序）：

1. `demo/README.md` + `demo/run-demo.mjs`：五分钟演示脚本，一条命令可复现
2. `docs/架构设计文档.md`：分层、槽位、事件模型、存储与安全边界
3. `docs/技术决策记录.md`：8 条 ADR，含为什么不做的判断
4. `docs/性能与可靠性报告.md`：实测门禁、覆盖率、稳定性与 NOT RUN 项

## 当前状态

已实现：Pi 架构、七件工具、权限闸门、Hooks、Plan Mode、Checkpoint、TINY.md 项目记忆、JSONL 会话与恢复、真实模型接入、mock 端到端演示。

已实现：Skills 渐进披露（索引进系统提示词，正文由 load_skill 按需加载）。

已实现：MCP stdio 接入（多服务器并行、故障隔离、工具注入）。

已实现：自动压缩摘要（LLM 摘要 + 降级占位）。

已实现：Ink 全屏 TUI（--tui）与普通 REPL 双界面、16 条斜杠命令、执行链路追踪、人工审批回调、工具状态分离、取消传播、Agent 评估中心与 token 费用台账（2026-12-07）。

运行时依赖：`@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`、`zod`、
`@modelcontextprotocol/sdk`（MCP stdio 协议，官方 SDK 避免自研 JSON-RPC）。Node 22+。
