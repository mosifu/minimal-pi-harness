import { describe, expect, it } from "vitest";
import { accumulateUsage, renderContext, type ContextSnapshot } from "../src/context/stats.js";
import type { AgentEvent } from "../src/contracts/events.js";

const usage = (input: number, output: number, cacheRead?: number): AgentEvent => ({
  type: "usage_reported",
  eventId: `e-${input}`, sessionId: "s1", runId: "r1", sequence: 1, at: Date.now(),
  usage: { inputTokens: input, outputTokens: output, ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}) },
  toolCalls: 0, durationMs: 1, model: "test",
});

describe("上下文 token 累计", () => {
  it("累加多次 usage_reported 的真实 token", () => {
    const result = accumulateUsage([usage(100, 20), usage(50, 10, 30)]);
    expect(result).toEqual({ input: 150, output: 30, cacheRead: 30, cacheWrite: 0 });
  });

  it("忽略非 usage 事件", () => {
    const result = accumulateUsage([
      { type: "run_start", eventId: "e0", sessionId: "s", runId: "r", sequence: 0, at: 1 },
      usage(10, 5),
    ]);
    expect(result.input).toBe(10);
  });

  it("无事件时全部为 0，不编造估算值", () => {
    expect(accumulateUsage([])).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  });
});

const snapshot: ContextSnapshot = {
  messageCount: 12,
  inputTokens: 30_000,
  outputTokens: 5_000,
  cacheReadTokens: 2_000,
  cacheWriteTokens: 0,
  compactAboveTokens: 60_000,
  skillCount: 3,
  mcpServerCount: 1,
  toolCount: 7,
};

describe("/context 报告", () => {
  it("展示消息、工具、技能、MCP 与真实 token", () => {
    const lines = renderContext(snapshot);
    const text = lines.join("\n");
    expect(text).toContain("消息数            12");
    expect(text).toContain("工具数            7");
    expect(text).toContain("Skills            3");
    expect(text).toContain("MCP 服务器        1");
    expect(text).toContain("缓存命中");
  });

  it("计算占用比例与压缩余量", () => {
    const text = renderContext(snapshot).join("\n");
    // 30k + 5k = 35k / 60k ≈ 58%
    expect(text).toContain("58%");
    expect(text).toContain("25,000");
  });

  it("明确说明 token 来自真实 usage，不是估算", () => {
    const text = renderContext(snapshot).join("\n");
    expect(text).toContain("不是字符数估算");
  });

  it("零阈值时不产生除零错误", () => {
    const text = renderContext({ ...snapshot, compactAboveTokens: 0 }).join("\n");
    // 阈值无效时不产生 NaN/Infinity；有用量时显示 <1% 也是可接受的保守表达。
    expect(text).not.toContain("NaN");
    expect(text).not.toContain("Infinity");
  });

  it("有用量但不足 1% 时显示 <1% 且进度条至少一格", () => {
    const text = renderContext({ ...snapshot, inputTokens: 45, outputTokens: 0 }).join("\n");
    expect(text).toContain("<1%");
    expect(text).toContain("█░░░");
  });
});
