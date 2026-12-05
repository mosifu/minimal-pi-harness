# QA 测试计划、功能清单、RTM 与用例

> 项目：Minimal Pi Harness
> Commit：`7f00a8f`
> 模式：Audit Mode（只测试记录，不修改业务代码）
> 轮次：QA-2026-12-05-R1

## 1. In / Out Scope

| 范围 | 内容 |
|---|---|
| In Scope | 已实现功能的单元、集成、E2E 验证：七工具、权限闸门、Hooks/Plan/Checkpoint、项目记忆、会话、Skills、MCP、真实/ mock 模型、CLI 入口、流式事件 |
| Out of Scope | 自动压缩摘要、全屏 TUI（TINY.md 声明尚未实现）；CI 流水线（仓库无 CI 配置）；浏览器/真机（CLI 项目）<br>注：此行为 R1 历史快照；自动压缩摘要后续已实现，全屏 TUI 已由用户决策移除。 |
| Blocked Scope | 无（本次未遇授权门禁） |
| Pending Scope | 无 |

## 2. 功能清单与 RTM

来源标记：D=文档确认，S=源码识别，I=推断（待确认预期）

| 功能 ID | 模块 | 功能点 | 来源 | 风险 | 用例 ID |
|---|---|---|---|---|---|
| F01 | CLI | 版本输出 | D/S | 低 | QA-001 |
| F02 | 工具 | 七件工具基础执行 | D/S | 中 | QA-002 |
| F03 | 工具 | 路径守卫（逃逸/符号链接） | D/S | 高 | QA-003 |
| F04 | 权限 | 风险分类（safe/write/destructive） | D/S | 高 | QA-004 |
| F05 | 权限 | 四站闸门 + headless ASK 拒绝 | D/S | 高 | QA-005 |
| F06 | 权限 | remember 语义 | S | 中 | QA-006 |
| F07 | 扩展 | Hooks 生命周期顺序 | D/S | 中 | QA-007 |
| F08 | 扩展 | Plan Mode 只读 | D/S | 高 | QA-008 |
| F09 | 扩展 | Checkpoint 快照与回滚 | D/S | 高 | QA-009 |
| F10 | 记忆 | 项目记忆注入系统提示词 | D/S | 中 | QA-010 |
| F11 | 会话 | JSONL 持久化与恢复 | D/S | 高 | QA-011 |
| F12 | 事件 | 流式增量与错误终态 | D/S | 高 | QA-012 |
| F13 | 模型 | mock 固定响应 | D/S | 低 | QA-013 |
| F14 | 模型 | 真实模型配置/超时/重试 | D/S | 高 | QA-014 |
| F15 | Skills | 技能发现与索引 | D/S | 中 | QA-015 |
| F16 | Skills | load_skill 按需加载 | D/S | 高 | QA-016 |
| F17 | Skills | 未知技能错误处理 | D/S | 中 | QA-017 |
| F18 | MCP | 配置校验 | D/S | 中 | QA-018 |
| F19 | MCP | stdio 连接与工具枚举 | D/S | 高 | QA-019 |
| F20 | MCP | 工具注入与命名冲突 | D/S | 高 | QA-020 |
| F21 | MCP | 工具调用与 isError | D/S | 高 | QA-021 |
| F22 | MCP | 故障隔离（降级为状态） | D/S | 高 | QA-022 |
| F23 | MCP | `--mcp` 状态与退出码 | D/S | 高 | QA-023 |
| F24 | MCP | auto 模式放行外部工具 | S/I | 高 | QA-024 |
| F25 | 配置 | 配置加载与环境变量覆盖 | D/S | 中 | QA-025 |
| F26 | 文档 | 文档与实现一致性 | D | 中 | QA-026 |
| F27 | 门禁 | typecheck/lint/test/build | D | 高 | QA-027 |
| F28 | 安全 | 密钥/端点泄露扫描 | D | 高 | QA-028 |

## 3. 风险评估（概率 × 影响，1–5）

| 功能 ID | 概率 | 影响 | 风险分 | 等级 | 理由 |
|---|---:|---:|---:|---|---|
| F03/F04/F05 | 3 | 5 | 15 | 高 | 路径逃逸与权限绕过会造成真实文件误写 |
| F08 | 3 | 5 | 15 | 高 | Plan Mode 写操作突破会破坏只读承诺 |
| F09 | 3 | 4 | 12 | 高 | 回滚失败导致数据丢失 |
| F11 | 3 | 4 | 12 | 高 | 会话损坏影响恢复 |
| F12 | 4 | 3 | 12 | 高 | 历史多次出现流式/终态 bug（FIX-001/004） |
| F14 | 4 | 3 | 12 | 高 | provider 间歇超时（历史实测） |
| F16/F19/F20/F21/F22/F23/F24 | 3 | 4 | 12 | 高 | 新实现模块，跨进程边界，历史缺陷 FIX-006/007 |
| F02/F07/F10/F15/F25/F26 | 2 | 3 | 6 | 中 | 已有测试覆盖，影响可控 |
| F01/F13 | 1 | 1 | 1 | 低 | 简单确定 |

## 4. 测试策略

| 层级 | 对象 | 方法 |
|---|---|---|
| 单元 | 纯函数/契约/解析 | 运行现有 vitest（F04、F12、F18、F25 等） |
| 集成 | MCP stdio 子进程、Skills 发现 | vitest 集成测试（F19-F22） |
| 系统/E2E | CLI 端到端 | 真实执行 `node dist/cli/index.js`，检查输出、退出码、副作用（F01-F11、F13-F17、F23-F24） |
| 静态审查 | 文档/配置/安全 | grep、文件比对（F26、F28） |
| 门禁 | 构建链 | 顺序执行四命令（F27） |

## 5. 测试用例

### 5.1 自动化套件（现有 vitest，按文件映射）

| 用例 ID | 命令/文件 | 覆盖功能 | 预期 |
|---|---|---|---|
| QA-AUTO-01 | `npm test`（全量 72 条） | F03,F04,F06,F09,F10,F11,F12,F15,F18,F19,F20,F21,F22,F25 | 72 passed |

### 5.2 手工/E2E 用例

| 用例 ID | 功能 | 场景 | 命令/步骤 | 预期结果 | 优先级 | 状态 |
|---|---|---|---|---|---|---|
| QA-001 | F01 | 版本输出 | `node dist/cli/index.js --version` | `minimal-pi-harness 0.1.0` | P2 | NOT RUN |
| QA-002 | F02 | mock 基础链路 | `node dist/cli/index.js -p "test" --mock` | 文本→ls→结论；无 notice；`[skills] discovered 1` | P1 | NOT RUN |
| QA-003 | F03 | 路径守卫 | 见 tests/tools.test.ts 已自动化；E2E 抽查：提示词要求读工作区外文件 | 被拒 | P1 | NOT RUN |
| QA-004 | F04 | 风险分类 | 自动化覆盖（pi-harness.test.ts） | 全过 | P1 | NOT RUN |
| QA-005 | F05 | headless ASK 拒绝 | `-p "在 docs 下新建 test.txt"` | `Permission denied: headless mode denies ASK`；无新文件 | P0 | NOT RUN |
| QA-006 | F06 | remember | 自动化覆盖 | 全过 | P2 | NOT RUN |
| QA-007 | F07 | Hooks 顺序 | `-p "读一下 package.json" --hooks --mock` | PreToolUse→PostToolUse→Stop | P1 | NOT RUN |
| QA-008 | F08 | Plan Mode | `-p "如果要加 MCP 支持，列出需要改的文件" --plan` | mode=plan；写操作被拒 | P0 | NOT RUN |
| QA-009 | F09 | Checkpoint | 自动化覆盖（pi-harness.test.ts） | 全过 | P1 | NOT RUN |
| QA-010 | F10 | 项目记忆 | 自动化覆盖（project-memory.test.ts） | 全过 | P2 | NOT RUN |
| QA-011 | F11 | 会话恢复 | `--list-sessions` 与 `--continue` | resumed N messages | P1 | NOT RUN |
| QA-012 | F12 | 流式终态 | 自动化覆盖（text-delta.test.ts 9 条） | 全过 | P0 | NOT RUN |
| QA-013 | F13 | mock 固定响应 | 同 QA-002 | 同 QA-002 | P2 | NOT RUN |
| QA-014 | F14 | 真实模型 | `-p "用一句话说明这个项目的用途"` | completed 或明确 failed+原因 | P1 | NOT RUN |
| QA-015 | F15 | 技能发现 | 同 QA-002 | `[skills] discovered 1` | P2 | NOT RUN |
| QA-016 | F16 | 技能加载 | `-p "用 code-review 技能审查一下 src\cli\index.ts"` | `● load_skill` + 按技能流程 | P1 | NOT RUN |
| QA-017 | F17 | 未知技能 | `-p "用 super-duper-skill 帮我审查代码"` | Unknown skill + 可用列表 | P2 | NOT RUN |
| QA-018 | F18 | MCP 配置校验 | 自动化覆盖（mcp.test.ts） | 全过 | P1 | NOT RUN |
| QA-019 | F19 | stdio 连接 | `--mcp` | `[mcp] 1/1 servers connected` | P1 | NOT RUN |
| QA-020 | F20 | 工具注入 | 自动化覆盖 | 全过 | P1 | NOT RUN |
| QA-021 | F21 | 工具调用 | `--permission-mode auto` + echo | `echo:hello-mcp` | P1 | NOT RUN |
| QA-022 | F22 | 故障隔离 | 临时改 command 为不存在二进制后 `--mcp` | error 态；退出码 1；不挂起 | P0 | NOT RUN |
| QA-023 | F23 | 状态与退出码 | 正常与故障两种 `--mcp` | 正常 0 / 故障 1 | P0 | NOT RUN |
| QA-024 | F24 | auto 放行 | 同 QA-021 | 同 QA-021 | P1 | NOT RUN |
| QA-025 | F25 | 配置加载 | 自动化覆盖（config.test.ts） | 全过 | P1 | NOT RUN |
| QA-026 | F26 | 文档一致性 | grep 比对 README/TINY/实施文档 与代码 | 无矛盾 | P2 | NOT RUN |
| QA-027 | F27 | 门禁 | typecheck→lint→test→build | 全绿 | P0 | NOT RUN |
| QA-028 | F28 | 安全扫描 | git grep 密钥/端点/密钥文件 | 无风险 | P0 | NOT RUN |

## 6. 测试数据与清理策略

| 数据 | 来源 | 清理 |
|---|---|---|
| mock 固定响应 | 代码内置 | 无需清理 |
| MCP mock server | `fixtures/mock-mcp/server.mjs` | 进程由 `--mcp` / runtime shutdown 关闭 |
| 故障隔离用 command | 临时改 `.minipi/config.json` | 执行后立即恢复原值，不提交 |
| 真实模型调用 | 机器级环境变量（不输出值） | 无本地数据 |
| 会话记录 | `~/.minipi/sessions` | 测试产生，不清理（用户历史数据，Audit Mode 不动） |
