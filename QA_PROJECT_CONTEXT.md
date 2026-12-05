# QA_PROJECT_CONTEXT — 项目 QA 上下文

> 生成时间：2026-12-05
> 用途：QA 测试的项目事实基线；只记录可核实内容，推断项明确标注。

## 1. 项目标识与测试对象版本

| 项目 | 内容 |
|---|---|
| 项目名 | Minimal Pi Harness（目录 `minimal-pi-harness/`） |
| 用途 | 终端编码智能体骨架，用于学习/求职展示（README 声明） |
| Git 分支 | `master` |
| Git Commit | `7f00a8fc8283578bdd110f26b51f36a01fcd2e38` |
| 工作区状态 | 干净（`## master...origin/master`，无未提交修改） |
| package.json name | `tinycode`（静态审查发现：与项目改名不符，见缺陷清单） |
| package.json bin | `tinycode` → `./dist/cli/index.js` |

## 2. 技术栈与环境

| 项目 | 内容 |
|---|---|
| 语言 | TypeScript（`"type": "module"`） |
| 运行时 | Node ≥ 22；实测可用（bash 环境 node 可执行） |
| 框架 | Pi SDK（`@earendil-works/pi-agent-core` / `pi-ai`）持有 Agent 循环 |
| 其他运行时依赖 | `zod`、`@modelcontextprotocol/sdk` 1.32.2 |
| 构建 | `tsc -p tsconfig.build.json` → `dist/` |
| 测试框架 | vitest 5.1.0；`vitest run` |
| 静态检查 | eslint 10.14.0、TypeScript 6.0.3 |
| 数据库 | 无（会话用 JSONL 文件） |
| 外部服务 | 阿里百炼 OpenAI-compatible（真实模型）；mock 模式零网络 |
| 配置文件 | `.minipi/config.json`（被 gitignore），会话 `~/.minipi/sessions` |

## 3. 模块结构（源码识别）

| 模块 | 文件 | 职责 |
|---|---|---|
| CLI 装配 | `src/cli/index.ts` | 参数解析、配置加载、各子系统装配、事件渲染、`--mcp` |
| 模型 | `src/model/registry.ts` | mock provider、百炼 provider、streamFn 输出上限/超时/重试 |
| Pi 适配 | `src/pi/adapter.ts`、`runtime.ts` | 工具→Pi AgentTool、五策略槽位、事件映射 |
| 契约 | `src/contracts/*.ts` | 事件、消息、工具、错误类型 |
| 工具 | `src/tools/*.ts` | 七件工具 + 路径守卫/参数解析/截断 |
| 权限 | `src/permissions/manager.ts` | 风险分类、四站闸门、remember |
| 扩展 | `src/features/*.ts` | Hooks、Checkpoint、项目记忆 |
| 会话 | `src/session/*.ts` | JSONL 持久化与恢复 |
| Skills | `src/skills/*.ts` | SKILL.md 发现、渐进披露、`load_skill` |
| MCP | `src/mcp/*.ts` | stdio 连接、故障隔离、工具注入、配置校验 |

## 4. 功能来源区分

| 来源 | 说明 |
|---|---|
| 文档确认 | README「它能做什么」、TINY.md「已实现/尚未实现」、各 docs/ 专题文档 |
| 源码识别 | 上述模块结构与导出函数 |
| 待确认预期 | 部分行为预期来自实现推断（如事件精确数量），不作为正式验收标准 |

## 5. 已知边界（文档声明）

- 权限是策略检查，不是 OS 沙箱。
- bash 工具继承用户 shell（Windows 为 CMD），不提供 Unix 兼容层。
- token 估算为字符启发式，非真实分词器。
- MCP 工具默认非只读；ask + headless 下会被拒，需 auto 模式。

## 6. 测试命令

| 命令 | 用途 |
|---|---|
| `npm run typecheck` | 类型检查 |
| `npm run lint` | 静态检查 |
| `npm test` | vitest 全量单测/集成测试 |
| `npm run build` | 构建 |
| `node dist/cli/index.js -p "..." --mock` | 零网络 E2E |
| `node dist/cli/index.js --mcp` | MCP 状态快照 |

## 7. 环境能力清单

| 能力 | 状态 |
|---|---|
| 读取完整工作区 | 可直接执行 |
| 终端命令 | 可直接执行 |
| 构建/测试 | 可直接执行 |
| 真实模型调用 | 需机器级环境变量 `DASHSCOPE_API_KEY`（存在与否只记录变量名，不输出值） |
| MCP stdio 子进程 | 可直接执行（fixtures/mock-mcp/server.mjs） |
| 浏览器/UI 测试 | 不适用（CLI 项目，无 Web UI） |
| 真机测试 | 不适用 |

## 8. 已有证据文件（本次测试前）

| 文件 | 内容 |
|---|---|
| `docs/测试用例.md` | 通用 8 条 + Skills/MCP 专项 9 条用例与历史实测结果 |
| `docs/真实链路稳定性验证.md` | 真实模型 3 次测试与结论修正 |
| `docs/修复文档.md` | FIX-001 ~ FIX-007 |

## 9. 本次测试 Resume State（轮次 QA-2026-12-05-R1）

| 项目 | 状态 |
|---|---|
| 当前阶段 | R2 Fix & Verify Mode 完成（用户授权后修复 BUG-001） |
| 已完成阶段 | Phase 0–10 全部执行；R2 修复+回归完成 |
| 已完成产物 | `QA_PROJECT_CONTEXT.md`、`TEST_SELF_CHECK.md`、`test-artifacts/TEST_PLAN.md` + 证据文件（含 R2 新证据） |
| 修复记录 | `docs/修复文档.md` FIX-008（BUG-001） |
| 工作区 | 改 `package.json`/`package-lock.json`，新增 `tests/metadata.test.ts`，业务源码 `src/` 零改动 |
| 最终结论 | PASS WITH RISKS |
| 未解决项 | QA-008 FLAKY（外部 provider）；代码覆盖率未测 |
| 下一步 | provider 恢复后重跑 QA-008；或按需补测覆盖率 |
