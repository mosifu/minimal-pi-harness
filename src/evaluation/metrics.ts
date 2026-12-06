import type { AgentEvent, RunStatus } from "../contracts/events.js";

/** 单次 run 的指标。所有字段直接来自事件，不推测。 */
export interface RunMetrics {
  runId: string;
  status: RunStatus | "running";
  /** 模型往返轮数（turn_start 计数）。 */
  turns: number;
  /** 实际执行的工具数（tool_end 计数）。 */
  toolCalls: number;
  /** 执行失败的工具数。 */
  toolFailures: number;
  /** 被拒绝的工具数（policy + human）。 */
  toolRejections: number;
  /** 按工具名拆分的调用数。 */
  byTool: Record<string, number>;
  /** 输入 token；无 usage 事件时为 0。 */
  inputTokens: number;
  /** 输出 token；无 usage 事件时为 0。 */
  outputTokens: number;
  /** 墙钟耗时（毫秒）。 */
  durationMs: number;
  /** warn 级告警数（不等于重试数，见文档）。 */
  warnings: number;
  /** 使用的模型标识。 */
  model: string;
}

/** 多次 run 的聚合指标。 */
export interface AggregateMetrics {
  runs: number;
  completed: number;
  failed: number;
  aborted: number;
  /** 完成数 / 有终态的 run 数；无终态时返回 0。 */
  successRate: number;
  totalTurns: number;
  totalToolCalls: number;
  toolFailureRate: number;
  toolRejectionRate: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  /** 有终态 run 的平均耗时。 */
  avgDurationMs: number;
  totalWarnings: number;
  byTool: Record<string, number>;
  perRun: RunMetrics[];
}

/** 安全除法：分母为 0 返回 0，避免 NaN 污染报告。 */
function rate(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

/**
 * 按 runId 分组计算单次指标。
 *
 * Flow: 事件数组 → 按 runId 分桶 → 逐桶累加 → RunMetrics[]。
 * 纯函数：不读文件、不依赖 runtime。
 *
 * @param events 事件日志（顺序不限）。
 * @returns 每个 run 一份指标，按首次出现顺序。
 */
export function calculateRunMetrics(events: readonly AgentEvent[]): RunMetrics[] {
  const order: string[] = [];
  const buckets = new Map<string, RunMetrics>();

  const bucketOf = (runId: string): RunMetrics => {
    if (!buckets.has(runId)) {
      order.push(runId);
      buckets.set(runId, {
        runId,
        status: "running",
        turns: 0,
        toolCalls: 0,
        toolFailures: 0,
        toolRejections: 0,
        byTool: {},
        inputTokens: 0,
        outputTokens: 0,
        durationMs: 0,
        warnings: 0,
        model: "",
      });
    }
    return buckets.get(runId)!;
  };

  for (const event of events) {
    const m = bucketOf(event.runId);
    switch (event.type) {
      case "turn_start":
        m.turns += 1;
        break;
      case "tool_end":
        m.toolCalls += 1;
        if (event.result.isError) m.toolFailures += 1;
        m.byTool[event.name] = (m.byTool[event.name] ?? 0) + 1;
        break;
      case "tool_rejected":
        m.toolRejections += 1;
        break;
      case "usage_reported":
        m.inputTokens = event.usage.inputTokens;
        m.outputTokens = event.usage.outputTokens;
        m.durationMs = event.durationMs;
        m.model = event.model;
        break;
      case "notice":
        if (event.level === "warn") m.warnings += 1;
        break;
      case "run_end":
        m.status = event.status;
        break;
      default:
        break;
    }
  }
  return order.map((id) => buckets.get(id)!);
}

/**
 * 聚合多次 run 的指标。
 *
 * @param events 事件日志，可跨多个 run / 会话。
 * @returns 聚合指标。
 */
export function aggregateMetrics(events: readonly AgentEvent[]): AggregateMetrics {
  const perRun = calculateRunMetrics(events);
  const terminal = perRun.filter((r) => r.status !== "running");
  const sum = (fn: (r: RunMetrics) => number) => terminal.reduce((acc, r) => acc + fn(r), 0);
  const byTool: Record<string, number> = {};
  for (const run of perRun) {
    for (const [name, count] of Object.entries(run.byTool)) {
      byTool[name] = (byTool[name] ?? 0) + count;
    }
  }
  const toolAttempts = sum((r) => r.toolCalls + r.toolRejections);
  return {
    runs: perRun.length,
    completed: terminal.filter((r) => r.status === "completed").length,
    failed: terminal.filter((r) => r.status === "failed").length,
    aborted: terminal.filter((r) => r.status === "aborted").length,
    successRate: rate(terminal.filter((r) => r.status === "completed").length, terminal.length),
    totalTurns: perRun.reduce((acc, r) => acc + r.turns, 0),
    totalToolCalls: perRun.reduce((acc, r) => acc + r.toolCalls, 0),
    toolFailureRate: rate(sum((r) => r.toolFailures), sum((r) => r.toolCalls)),
    toolRejectionRate: rate(sum((r) => r.toolRejections), toolAttempts),
    totalInputTokens: perRun.reduce((acc, r) => acc + r.inputTokens, 0),
    totalOutputTokens: perRun.reduce((acc, r) => acc + r.outputTokens, 0),
    avgDurationMs: rate(sum((r) => r.durationMs), terminal.length),
    totalWarnings: perRun.reduce((acc, r) => acc + r.warnings, 0),
    byTool,
    perRun,
  };
}

/**
 * 比较两个版本的聚合指标，输出可打印的对比行。
 *
 * @param before 基线版本。
 * @param after  新版本。
 * @returns 每个指标一行 `名称: A → B (+diff)`。
 */
export function compareMetrics(before: AggregateMetrics, after: AggregateMetrics): string[] {
  const rows: Array<[string, number, number]> = [
    ["task success rate", before.successRate, after.successRate],
    ["tool failure rate", before.toolFailureRate, after.toolFailureRate],
    ["tool rejection rate", before.toolRejectionRate, after.toolRejectionRate],
    ["avg duration (ms)", before.avgDurationMs, after.avgDurationMs],
    ["total input tokens", before.totalInputTokens, after.totalInputTokens],
    ["total output tokens", before.totalOutputTokens, after.totalOutputTokens],
    ["total tool calls", before.totalToolCalls, after.totalToolCalls],
  ];
  return rows.map(([name, a, b]) => {
    const diff = b - a;
    const sign = diff > 0 ? "+" : "";
    return `${name}: ${a.toFixed(2)} → ${b.toFixed(2)} (${sign}${diff.toFixed(2)})`;
  });
}
