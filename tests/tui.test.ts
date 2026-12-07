import React from "react";
import { renderToString } from "ink";
import { describe, expect, it, vi } from "vitest";
import { App, appendDelta, type DisplayLine } from "../src/tui/App.js";
import type { CostSummary } from "../src/cost/ledger.js";

const cost: CostSummary = {
  runs: 3,
  inputTokens: 12345,
  outputTokens: 678,
  cacheReadTokens: 90,
  cacheWriteTokens: 0,
  totalCost: 0.012345,
  unpricedRuns: 0,
};

const lines: DisplayLine[] = [
  { id: "h1", speaker: "system", text: "--- 历史对话 ---" },
  { id: "h2", speaker: "you", text: "写个冒泡排序" },
  { id: "h3", speaker: "assistant", text: "已完成" },
];

function makeProps(overrides: Record<string, unknown> = {}) {
  return {
    initialLines: lines,
    model: "dashscope/deepseek-v4.1-flash-1017",
    mode: "ask",
    busy: false,
    approval: undefined,
    onSubscribe: vi.fn(),
    getCost: () => cost,
    onSubmit: vi.fn(async () => undefined),
    onCommand: vi.fn(async () => []),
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

  it("展示恢复的历史对话", () => {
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

  it("流式增量合并到最后一条 assistant 行，不逐字刷屏", () => {
    let result = appendDelta([], "我先");
    result = appendDelta(result, "查看");
    result = appendDelta(result, "项目。");
    expect(result).toHaveLength(1);
    expect(result[0]?.speaker).toBe("assistant");
    expect(result[0]?.text).toBe("我先查看项目。");

    // 中间插入别的角色后，新 delta 应另起一行。
    const withTool = [...result, { id: "t1", speaker: "tool", text: "ls" }];
    const next = appendDelta(withTool, "已完成");
    expect(next).toHaveLength(3);
    expect(next[2]?.text).toBe("已完成");
  });

  it("订阅在挂载时注册一次", () => {
    const onSubscribe = vi.fn();
    renderToString(React.createElement(App, makeProps({ onSubscribe })), { columns: 100 });
    expect(onSubscribe).toHaveBeenCalledTimes(1);
  });
});
