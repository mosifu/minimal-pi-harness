import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/contracts/events.js";
import { formatTrace, renderTrace } from "../src/cli/trace.js";

function ev(seq: number, type: AgentEvent["type"], extra: Record<string, unknown> = {}, at = 1000 + seq * 100): AgentEvent {
  return {
    eventId: `r1:${seq}`,
    sessionId: "s1",
    runId: "r1",
    sequence: seq,
    at,
    type,
    ...extra,
  } as AgentEvent;
}

const events: AgentEvent[] = [
  ev(0, "run_start"),
  ev(1, "turn_start", { turn: 0 }),
  ev(2, "message_delta", { turn: 0, delta: "你好" }),
  ev(3, "tool_start", { turn: 0, toolCallId: "t1", name: "ls", args: { path: "." } }),
  ev(4, "tool_end", { turn: 0, toolCallId: "t1", name: "ls", result: { content: "ok", isError: false }, durationMs: 12 }),
  ev(5, "notice", { level: "warn", message: "provider slow" }),
  ev(6, "turn_end", { turn: 0 }),
  ev(7, "run_end", { status: "completed", resultText: "你好" }),
];

describe("执行链路格式化", () => {
  it("全部事件按序渲染，相对时间从第一个事件起算", () => {
    const lines = formatTrace(events);
    expect(lines).toHaveLength(8);
    expect(lines[0].elapsedMs).toBe(0);
    expect(lines[1].elapsedMs).toBe(100);
    expect(lines[0].label).toBe("run_start");
    expect(lines[2].label).toBe("    message_delta");
  });

  it("按类别过滤", () => {
    expect(formatTrace(events, "tool").map((l) => l.eventId)).toEqual(["r1:3", "r1:4"]);
    expect(formatTrace(events, "llm").map((l) => l.eventId)).toEqual(["r1:2"]);
    expect(formatTrace(events, "error").map((l) => l.eventId)).toEqual(["r1:5"]);
    expect(formatTrace(events, "agent").map((l) => l.eventId)).toEqual(["r1:0", "r1:1", "r1:6", "r1:7"]);
  });

  it("按 runId 过滤", () => {
    const other = ev(0, "run_start", {}, 2000);
    other.runId = "r2";
    other.eventId = "r2:0";
    expect(formatTrace([...events, other], "all", "r2").map((l) => l.eventId)).toEqual(["r2:0"]);
  });

  it("空结果返回空数组", () => {
    expect(formatTrace([])).toEqual([]);
    expect(formatTrace(events, "tool").length).toBeGreaterThan(0);
    expect(formatTrace([events[0]], "tool")).toEqual([]);
  });

  it("渲染为带时间戳的文本行", () => {
    const lines = renderTrace(formatTrace(events));
    expect(lines[0]).toContain("00:00.000");
    expect(lines[0]).toContain("run_start");
    expect(lines[3]).toContain("00:00.300");
    expect(lines[3]).toContain("ls");
  });

  it("warn 级别 notice 归入 error 过滤", () => {
    const info = ev(8, "notice", { level: "info", message: "ok" });
    expect(formatTrace([...events, info], "error").map((l) => l.eventId)).toEqual(["r1:5"]);
    expect(formatTrace([...events, info], "agent").map((l) => l.eventId)).toContain("r1:8");
  });
});

describe("/trace 命令", () => {
  it("deps 注入事件后输出 trace 头部与行", async () => {
    const { executeSlashCommand } = await import("../src/cli/slash.js");
    const lines = await executeSlashCommand("/trace tool", {
      sessionId: "s1", model: "m", sessions: [], skills: [], mcpStatuses: [],
      planMode: false, permissionMode: "ask",
      startNewSession: () => "", resetContext: () => {}, attachSession: () => 0,
      availableModels: () => [], switchModel: async () => {}, compact: async () => false,
      readEvents: () => events,
    });
    expect(lines[0]).toContain("Execution trace");
    expect(lines[0]).toContain("filter=tool");
    expect(lines).toHaveLength(3);
  });

  it("无事件与无匹配分别给出提示", async () => {
    const { executeSlashCommand } = await import("../src/cli/slash.js");
    const base = {
      sessionId: "s1", model: "m", sessions: [], skills: [], mcpStatuses: [],
      planMode: false, permissionMode: "ask",
      startNewSession: () => "", resetContext: () => {}, attachSession: () => 0,
      availableModels: () => [], switchModel: async () => {}, compact: async () => false,
    };
    expect((await executeSlashCommand("/trace", { ...base, readEvents: () => [] }))[0]).toContain("还没有事件");
    expect((await executeSlashCommand("/trace tool", { ...base, readEvents: () => [events[0]] }))[0]).toContain("没有匹配");
  });
});
