import React from "react";
import { renderToString } from "ink";
import { describe, expect, it, vi } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { App, type DisplayLine } from "../src/tui/App.js";
import { createExitHandler, eventToLine, historyLines } from "../src/tui/run-tui.js";
import type { CostSummary } from "../src/cost/ledger.js";

const cost: CostSummary = {
  runs: 3,
  inputTokens: 12345,
  outputTokens: 678,
  cacheReadTokens: 90,
  cacheWriteTokens: 0,
  totalCost: 0.012345,
  unpricedRuns: 0, legacyRuns: 0,
};

const lines: DisplayLine[] = [
  { id: "h1", speaker: "system", text: "--- 历史对话 ---" },
  { id: "h2", speaker: "you", text: "写个冒泡排序" },
  { id: "h3", speaker: "assistant", text: "已完成" },
];

function makeProps(overrides: Record<string, unknown> = {}) {
  return {
    lines,
    model: "dashscope/deepseek-v4.1-flash-1017",
    mode: "ask",
    approval: undefined,
    getCost: () => cost,
    onSubmit: vi.fn(async () => undefined),
    onCommand: vi.fn(async () => undefined),
    onApproval: vi.fn(),
    ...overrides,
  };
}

describe("全屏 TUI 渲染", () => {
  it("状态栏展示模型、模式、费用与 token", () => {
    const out = renderToString(React.createElement(App, makeProps()), { columns: 100 });
    expect(out).toContain("deepseek-v4.1-flash-1017");
    expect(out).toContain("ask");
    expect(out).toContain("¥0.012345");
    expect(out).toContain("12345");
    expect(out).toContain("678");
    expect(out).toContain("cache 90");
  });

  it("展示传入的对话行", () => {
    const out = renderToString(React.createElement(App, makeProps()), { columns: 100 });
    expect(out).toContain("写个冒泡排序");
    expect(out).toContain("已完成");
  });

  it("无费用记录时显示 0 runs", () => {
    const out = renderToString(React.createElement(App, makeProps({
      getCost: () => ({ ...cost, runs: 0, totalCost: 0 }),
    })), { columns: 100 });
    expect(out).toContain("¥0.000000 (0 runs)");
  });

  it("有未定价 run 时明确标注", () => {
    const out = renderToString(React.createElement(App, makeProps({
      getCost: () => ({ ...cost, unpricedRuns: 2 }),
    })), { columns: 100 });
    expect(out).toContain("2 未定价");
  });

  it("审批请求显示确认条", () => {
    const out = renderToString(React.createElement(App, makeProps({
      approval: { toolCallId: "t1", toolName: "write", args: { path: "a.txt" }, reason: "ask" },
    })), { columns: 100 });
    expect(out).toContain("审批 write");
    expect(out).toContain("[y]一次");
  });
});

describe("历史行转换", () => {
  it("新会话不产生任何历史行", () => {
    expect(historyLines([])).toEqual([]);
  });

  it("只取 user/assistant 文本，过滤工具结果", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "你好" }] },
      { role: "assistant", content: [{ type: "text", text: "收到" }] },
      { role: "toolResult", content: [{ type: "text", text: "不该显示" }] },
    ] as AgentMessage[];
    const result = historyLines(messages);
    expect(result).toHaveLength(2);
    expect(result[0]?.speaker).toBe("you");
    expect(result[0]?.text).toBe("你好");
    expect(result.every((l) => !l.text.includes("不该显示"))).toBe(true);
  });
});

describe("退出桥接", () => {
  it("先卸载 Ink 再通知宿主，且顺序可验证", () => {
    const calls: string[] = [];
    const handler = createExitHandler(
      () => calls.push("unmount"),
      () => calls.push("onExit"),
      () => calls.push("mark"),
    );
    handler();
    expect(calls).toEqual(["mark", "unmount", "onExit"]);
  });
});

describe("事件到展示行", () => {
  it("run_start / usage_reported 不产生对话行", () => {
    expect(eventToLine({ type: "run_start", eventId: "e0", sessionId: "s1", runId: "r", sequence: 0, at: 1 }, 0)).toBeNull();
  });

  it("message_delta 产生 assistant 行", () => {
    const line = eventToLine({
      type: "message_delta", eventId: "e1", sessionId: "s1", runId: "r", sequence: 1, at: 1,
      turn: 1, delta: "我",
    }, 1);
    expect(line?.speaker).toBe("assistant");
    expect(line?.text).toBe("我");
  });

  it("tool_rejected 标记错误并给出原因", () => {
    const line = eventToLine({
      type: "tool_rejected", eventId: "e2", sessionId: "s1", runId: "r", sequence: 2, at: 1,
      turn: 0, toolCallId: "t", name: "bash", reason: "destructive command", source: "policy",
    }, 2);
    expect(line?.isError).toBe(true);
    expect(line?.text).toContain("destructive command");
  });
});
