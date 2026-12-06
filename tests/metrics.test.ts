import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/contracts/events.js";
import {
  aggregateMetrics,
  calculateRunMetrics,
  compareMetrics,
} from "../src/evaluation/metrics.js";

function ev(seq: number, type: AgentEvent["type"], runId = "r1", extra: Record<string, unknown> = {}): AgentEvent {
  return {
    eventId: `${runId}:${seq}`,
    sessionId: "s1",
    runId,
    sequence: seq,
    at: 1000 + seq * 100,
    type,
    ...extra,
  } as AgentEvent;
}

/** 一个完整成功的 run：2 轮、2 次工具调用、1 次警告。 */
const successRun: AgentEvent[] = [
  ev(0, "run_start"),
  ev(1, "turn_start", "r1", { turn: 0 }),
  ev(2, "tool_start", "r1", { turn: 0, toolCallId: "t1", name: "read", args: {} }),
  ev(3, "tool_end", "r1", { turn: 0, toolCallId: "t1", name: "read", result: { content: "ok", isError: false }, durationMs: 5 }),
  ev(4, "turn_start", "r1", { turn: 1 }),
  ev(5, "tool_start", "r1", { turn: 1, toolCallId: "t2", name: "write", args: {} }),
  ev(6, "tool_end", "r1", { turn: 1, toolCallId: "t2", name: "write", result: { content: "ok", isError: true }, durationMs: 10 }),
  ev(7, "notice", "r1", { level: "warn", message: "slow" }),
  ev(8, "usage_reported", "r1", { usage: { inputTokens: 100, outputTokens: 20 }, toolCalls: 2, durationMs: 900, model: "mock" }),
  ev(9, "run_end", "r1", { status: "completed", resultText: "done" }),
];

describe("单次 run 指标", () => {
  it("从事件提取全部字段", () => {
    const [m] = calculateRunMetrics(successRun);
    expect(m.status).toBe("completed");
    expect(m.turns).toBe(2);
    expect(m.toolCalls).toBe(2);
    expect(m.toolFailures).toBe(1);
    expect(m.toolRejections).toBe(0);
    expect(m.byTool).toEqual({ read: 1, write: 1 });
    expect(m.inputTokens).toBe(100);
    expect(m.outputTokens).toBe(20);
    expect(m.durationMs).toBe(900);
    expect(m.warnings).toBe(1);
    expect(m.model).toBe("mock");
  });

  it("拒绝与失败分开计数", () => {
    const events = [
      ev(0, "tool_rejected", "r1", { toolCallId: "t3", name: "bash", reason: "x", source: "human" }),
      ...successRun,
    ];
    expect(calculateRunMetrics(events)[0].toolRejections).toBe(1);
    expect(calculateRunMetrics(events)[0].toolFailures).toBe(1);
  });

  it("无 usage 事件时 token 与耗时保持 0", () => {
    const [m] = calculateRunMetrics([ev(0, "run_start"), ev(1, "run_end", "r1", { status: "aborted", resultText: "" })]);
    expect(m.inputTokens).toBe(0);
    expect(m.durationMs).toBe(0);
    expect(m.status).toBe("aborted");
  });

  it("无终态的事件序列保持 running", () => {
    expect(calculateRunMetrics([ev(0, "run_start")])[0].status).toBe("running");
  });
});

describe("聚合指标", () => {
  it("多 run 聚合且按首次出现顺序", () => {
    const failedRun = [
      ev(0, "run_start", "r2"),
      ev(1, "run_end", "r2", { status: "failed", resultText: "", error: { code: "runtime_error", message: "x", retryable: false } }),
    ];
    const agg = aggregateMetrics([...successRun, ...failedRun]);
    expect(agg.runs).toBe(2);
    expect(agg.completed).toBe(1);
    expect(agg.failed).toBe(1);
    expect(agg.aborted).toBe(0);
    expect(agg.successRate).toBe(0.5);
    expect(agg.perRun.map((r) => r.runId)).toEqual(["r1", "r2"]);
  });

  it("分母为 0 时返回 0，不产生 NaN", () => {
    const agg = aggregateMetrics([]);
    expect(agg.successRate).toBe(0);
    expect(agg.toolFailureRate).toBe(0);
    expect(agg.avgDurationMs).toBe(0);
    expect(Number.isNaN(agg.successRate)).toBe(false);
  });

  it("拒绝率分母含被拒调用", () => {
    const events = [
      ...successRun,
      ev(0, "tool_rejected", "r1", { toolCallId: "t3", name: "bash", reason: "x", source: "policy" }),
    ];
    const agg = aggregateMetrics(events);
    // 2 次执行 + 1 次拒绝 = 3 次尝试，拒绝率 1/3
    expect(agg.toolRejectionRate).toBeCloseTo(1 / 3);
  });

  it("工具调用数跨 run 累加", () => {
    const twice = [...successRun, ...successRun.map((e) => ({ ...e, runId: "r2", eventId: e.eventId.replace("r1", "r2") }))];
    expect(aggregateMetrics(twice).totalToolCalls).toBe(4);
    expect(aggregateMetrics(twice).byTool).toEqual({ read: 2, write: 2 });
  });
});

describe("版本对比", () => {
  it("输出所有关键指标的变化方向", () => {
    const before = aggregateMetrics(successRun);
    const after = aggregateMetrics([
      ...successRun.map((e) => e.type === "run_end" ? { ...e, status: "failed" as const } : e),
    ]);
    const lines = compareMetrics(before, after);
    expect(lines).toHaveLength(7);
    expect(lines[0]).toContain("task success rate");
    expect(lines[0]).toContain("-1.00");
    expect(lines.some((l) => l.includes("total input tokens"))).toBe(true);
  });
});
