# Agent 评估中心

> 实现日期：2026-12-06 · 阶段三
> 设计来源：ChatGPT 建议中的 Evaluation Center 与 Agent Regression Testing。

## 一、问题

单测验证"代码逻辑对不对"，Agent 评估验证"任务完成得好不好"。
后者有不确定性，需要专门的指标体系与数据集回归——这是很多 Agent 项目缺失的部分。

本项目已有完整的事件日志（阶段一），评估直接消费它，不需要另造数据采集链路。

## 二、三层结构

```text
事件日志（AgentEvent[]）
  ↓ calculateRunMetrics / aggregateMetrics
单次与聚合指标（src/evaluation/metrics.ts）
  ↓ /metrics 命令
交互模式实时查看

用例数据集（JSONL）
  ↓ runDataset（注入 run 函数）
评估报告（含 passRate 与指标）
  ↓ --compare
版本回归对比
```

## 三、指标口径

| 指标 | 来源 | 说明 |
|---|---|---|
| 成功率 | `run_end.status === completed` | 分母为有终态的 run |
| 工具失败率 | `tool_end.result.isError` | 分母为实际执行的工具数 |
| 工具拒绝率 | `tool_rejected` | 分母为执行+拒绝 |
| token / 耗时 | `usage_reported` | 来自 Provider 真实 usage，非估算 |
| 轮数 | `turn_start` | 模型往返次数 |
| 告警数 | `notice(level=warn)` | **不等于重试数**（见边界） |

分母为 0 一律返回 0，不产生 NaN——空数据集评估报告可安全读取。

## 四、数据集格式

JSONL，每行一个用例：

```json
{"id":"a","prompt":"你好","expectText":"收到","description":"基础响应"}
```

`expectText` 省略时，只检查 `status === completed`；填了则要求结果文本包含它。

## 五、命令

```bash
# 交互模式查看当前会话指标
/metrics

# 跑数据集评估
node dist/cli/index.js --eval ds.jsonl --eval-version v1 --eval-out report.json

# 对比两个版本
node dist/cli/index.js --compare old.json new.json
```

报告是完整 JSON，包含每个用例的实际结果、判定理由、token 与耗时。

## 六、工程取舍

- **评估逻辑纯函数化**：`judgeCase` / `runDataset` / `aggregateMetrics` 全部不碰 IO，
  21 条测试确定性覆盖；`--eval` 只负责装配 runtime 与写文件。
- **数据集 runner 注入 run 函数**：不绑定具体模型或 runtime，未来可接 HTTP API。
- **每个 case 前 `agent.reset()`**：上下文隔离，避免前一个用例影响后一个。
- **报告自包含**：指标直接嵌在报告里，不需要原始事件日志也能对比。

## 七、实现中发现并修复的真实缺陷

**runId 恒为 `"pi-run"` 导致多 run 事件被去重误杀。**

阶段一的确定性 `eventId = ${runId}:${sequence}` 与"每次 prompt 把 sequence 重置为 0"
组合后，第二次 run 的所有事件 id 与第一次完全相同，被 `SessionManager.recordEvent`
的内存去重全部丢弃。表现是：eval 的第二个 case 报告 `status=running`、事件日志里只有第一个 run。

修复：每次 `prompt()` 用 uuidv7 生成唯一 `currentRunId`。这同时让按 run 分组的指标更准确。

## 八、验证

| 检查 | 结果 |
|---|---|
| 新增测试 | 指标 9 + 数据集 9 + eval runner 5 = 23 条 |
| 全量测试 | **177 → 191 条**，21 个文件全过 |
| 四门禁 | 全绿 |
| 端到端 mock | 两个 case 分别落盘，2 个独立 runId |
| 端到端真实模型 | 两个 case 均 completed，passRate 100%，in=928/out=414，平均 2365ms |
| `--compare` | 正确输出 `pass rate: 50.0% → 100.0%` 与用例级变化 |

证据：`test-artifacts/qa-eval-tmp/report.json`、`report-real.json`。

## 九、边界

- `warnings` 不等于重试率——当前 `notice` 发出点是"模型无文本"告警，不是重试计数。
  要测重试率需单独事件，未实现。
- 数据集判定只支持文本包含与终态；不支持结构化断言或 LLM-as-judge。
- 成本不在单测报告中：按 run 的费用记入 `~/.minipi/costs.jsonl`，用 `/cost` 查询；
  数据集评估不输出 Cost per Task，避免把不同任务的成本混为均值。
- 每个 case 的轮数与工具失败拆分未写入报告（报告中如实填 0），
  完整数据仍在事件日志里，可用 `/metrics` 查看。
