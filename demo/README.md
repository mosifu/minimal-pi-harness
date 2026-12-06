# 五分钟演示脚本

> 目标：用一条命令跑通整个 harness，边跑边讲工程决策。
> 不需要 API key、不需要网络——mock provider 足够展示所有机制。

## 运行

```bash
npm run build
node demo/run-demo.mjs
```

完整输出见 `test-artifacts/EV-DEMO.txt`。

---

## 开场（30 秒）

> "这是一个 Agent Harness，不是聊天界面。核心决策是：**循环属于 Pi SDK，策略属于我们**。
> 我只实现围绕循环的五个策略槽位——模型适配、上下文投影、权限闸门、结果加工、事件映射。
> 今天用 mock 模式演示，避免网络影响。"

---

## 第一段：一次 run 与事件落盘（60 秒）

脚本执行一次性 prompt，产出 13 条事件。

**讲什么**：

- 事件不是日志文本，是**有契约的结构化数据**：`eventId`、`runId`、`sequence`、`parentEventId`
- `runId` 每次 prompt 唯一（uuidv7），`sequence` 在 run 内从 0 递增
- 事件写入独立 `<id>.events.jsonl`，与消息文件分开

**可追问点**：为什么分开存？
> 因为 `setTitle()` 会原子重写消息文件。事件同文件会被静默抹掉。
> 这是从既有代码行为推导出的约束，不是风格偏好。

---

## 第二段：`/trace` 回放执行链（60 秒）

脚本输出 13 条事件的相对时间与类型序列：

```
run_start → turn_start → message_delta → message_end → tool_start → tool_end
→ turn_end → turn_start → ... → usage_reported → run_end
```

**讲什么**：

- 四级嵌套：run → turn → message/tool
- `parentEventId` 把事件串成链路，可过滤 `/trace tool`
- 终态 `run_end` 永远是最后一个——由 `finishRun()` 保证唯一

**可追问点**：为什么 tool_start 在 tool_approved 之前？
> Pi 在审批钩子之前就发 `tool_execution_start`。所以 `tool_start` 的语义是
> "准备调用"，不是"已获授权"。授权由 `tool_approved` 单独表示。
> 我没有改 SDK，而是修正了事件语义——Approve ≠ Completed。

---

## 第三段：`/metrics` 指标（60 秒）

脚本输出：

```
success rate      100.0% (1/1)
tool failure rate 0.0% (1 calls)
tokens            in=3073 out=14
by tool           ls=1
```

**讲什么**：

- 指标全部来自真实事件，`usage_reported` 是 Provider 返回的 usage，不估算
- 分母为 0 返回 0，不产生 NaN
- 这是 Agent 评估与传统单测的区别：输出不确定，需要指标而非断言

**诚实边界**：`warnings` 不等于重试率——当前没有单独的重试事件，不编造数据。

---

## 第四段：会话恢复（60 秒）

脚本用 `--continue` 恢复同一会话，`/sessions` 列出历史。

**讲什么**：

- 消息存定稿（`message_end`），不存流式增量——转录的稳定边界是消息
- 事件单独存，可回放
- UI 会话恢复 ≠ Agent 执行恢复：恢复执行涉及外部副作用保护，本项目未实现

---

## 第五段：演示人工审批（60 秒，可选）

如果时间允许，用真实模型演示写文件审批：

```bash
# 在一个临时目录里
node dist/cli/index.js
> 创建 hello.txt，内容 test
[审批] write {"path":"hello.txt","content":"test\n"}
  [y] 允许一次  [l] 永久允许该工具  [n] 拒绝
> y
```

**讲什么**：

- 审批在 `beforeToolCall` 等待，工具在授权前**根本不会执行**
- 静态 `deny` 不可被人工覆盖（如 destructive 命令）
- `always` 只按工具名记忆，不按参数——避免权限语义漂移

证据：`EV-APPROVE-E2E.txt`（拒绝）、`EV-APPROVE-YES.txt`（批准）

---

## 收尾（30 秒）

> "这个项目有三条主线：**事件一等公民 → 权限闸门分层 → 质量可度量**。
> 每一步都有对应的修复记录，10 个 FIX 文档记录了症状、根因、修法、验证方式。
> 191 条测试全部离线可跑。"

---

## 常见追问速查

| 问题 | 答案要点 |
|---|---|
| 为什么不用 Ink 做全屏 TUI？ | 会话持续性靠循环不靠渲染；用户已否定全屏 TUI |
| 为什么不自研 Agent Loop？ | 差异化就在"循环属于 Pi"；自研会丢掉核心卖点 |
| 为什么事件不用 SQLite？ | 规模下 JSONL 够用，append-only 更简单可讲 |
| 怎么证明幂等？ | 重复 eventId 被去重；`session/storage.ts` 的 loadEvents 测试 |
| 怎么证明取消正确？ | 端到端两次 abort 只有 1 个 run_end；文档有证据 |
| 失败了怎么定位？ | `/trace` 回放 + `docs/修复文档.md` 10 条记录 |
| 下一步做什么？ | 多 Agent 编排、LLM-as-judge 评估、成本治理（均未实现，如实说明） |
