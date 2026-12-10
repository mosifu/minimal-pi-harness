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
| 当前阶段 | R3 Fix & Verify Mode 完成（修复重定向绕过闸门 FIX-009） |
| 已完成阶段 | Phase 0–10 全部执行；R2 修复+回归完成 |
| 已完成产物 | `QA_PROJECT_CONTEXT.md`、`TEST_SELF_CHECK.md`、`test-artifacts/TEST_PLAN.md` + 证据文件（含 R2 新证据） |
| 修复记录 | `docs/修复文档.md` FIX-008（BUG-001）、FIX-009（重定向绕过） |
| 工作区 | R2 改包元数据；R3 改 `src/permissions/manager.ts` + 测试 |
| 最终结论 | PASS WITH RISKS |
| 未解决项 | QA-008 FLAKY（外部 provider）；代码覆盖率未测；R5 越界读（已知边界） |
| 下一步 | 按建议顺序：①已修重定向 ②补覆盖率 ③评估自动压缩摘要 |


---

## R5 上下文更新（2026-12-07）

### 测试对象版本
| 项 | 值 |
|---|---|
| Git Commit | `bc1ad9fd2141882a1d380b28186250f93bc24beb` |
| 分支状态 | master，ahead origin/master 1（推送受阻） |
| 测试数 | 253 条 / 28 文件 |
| 新增运行时依赖 | ink@8.0.0、react@19.3.1（ADR-009） |
| package.json name | minimal-pi-harness（已修复，旧记录过时） |

### R5 新增功能范围
1. **全屏 TUI**（src/tui/）：--tui 开关、滚动对话区、审批条、费用状态栏；非 TTY 回退 REPL。
2. **费用管理**（src/cost/）：闲忙定价、缓存 token、JSONL 台账、/cost 命令。
3. **会话恢复**：候选选择、历史展示、sessionId 写入正确性（FIX-013~016）。

### 环境能力
| 能力 | 状态 |
|---|---|
| 终端命令 / 构建 / 单测 | 可直接执行 |
| Mock 端到端（非 TTY） | 可直接执行，用 MINIPI_HOME 隔离 |
| 真实模型调用 | 可用但产生费用；本轮不执行写操作 |
| TTY 全屏交互 | 当前环境不支持（Windows Python 无 termios，无 script 命令）；TUI 逻辑用 renderToString + 纯函数覆盖 |
| 真实 PR 推送 | BLOCKED：SSL 握手失败 / 502 |

### R5 已发现缺陷
- BUG-R5-001（P0，资金）：calculateCost 误认为 input 含 cacheRead，
  383/383 真实样本证明二者并列，导致费用最多低估约 82%。证据见 EV-R5-BUG001-BEFORE.txt。

---

## R9 上下文更新（2026-12-10）— 全量复测

| 项 | 值 |
|---|---|
| Git Commit | `a434f6997aea901710fe27b8daecf5606dd8e860`（master，clean，与 origin 同步） |
| 轮次 / 模式 | QA-2026-12-10-R9 / Audit Mode（未改业务源码） |
| 实测测试数 | 33 文件 / 304 测试全过；四门禁 exit 0 |
| 实测覆盖率 | 语句 75.53% / 分支 64.9% / 函数 79.54% / 行 77.67% |
| 结论 | PASS WITH RISKS |
| 新增缺陷 | BUG-R9-001（P1，未修复）：多服务器 MCP 懒连接写空工具缓存；根因 `src/mcp/lazy.ts:157`；L4 复现 ×2 |
| 测试盲区 | `tests/mcp-lazy.test.ts` 仅单服务器配置，无法触发多服路径（与 R5 漏检同源） |
| 文档漂移（待确认，非产品缺陷） | README 覆盖率数字过时；实施文档 §9 事件数 14≠13、§10「TUI 已移除」与现状矛盾 |
| 下一步 | ~~待用户授权修复~~ **已完成（R9-FIX）**：BUG-R9-001 已修 + 2 条回归；README/实施文档漂移已更新 |
| 恢复入口 | TEST_SELF_CHECK.md「R9 增补摘要」+「R9-FIX 修复后更新」+ test-artifacts/TEST_PLAN_R9.md + decision.tsv |

### R9-FIX 更新（2026-12-10，用户授权修复）

| 项 | 值 |
|---|---|
| 模式 | Fix & Verify Mode（仅修审计发现项） |
| 业务源码改动 | `src/mcp/lazy.ts`（readToolCache 空列表整体失效）；`tests/mcp-lazy.test.ts`（+2 双服务器回归）；`eslint.config.js`（QA 脚本 Node 全局豁免） |
| 文档改动 | README.md（306 测试/新覆盖率）、docs/实施文档.md（TUI 状态 + 事件数）、docs/修复文档.md（FIX-020）、docs/测试用例.md（R9-F 验证）、TEST_SELF_CHECK.md（R9-FIX 段） |
| 修复后门禁 | typecheck/lint/test/build 全 exit 0；306 测试；覆盖率 75.55/65.03/79.54/77.68 |
| 修复后结论 | **PASS**（R9 的 PASS WITH RISKS 风险项全部消除） |
| 未执行 | git commit / push（playbook 规定待用户裁决） |
| 回滚路径 | 修复前状态可通过 `git diff` 逐项回退；关键逻辑改动仅 lazy.ts 4 行 |
