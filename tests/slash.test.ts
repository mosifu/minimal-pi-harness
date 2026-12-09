import { describe, expect, it } from "vitest";
import {
  COMMAND_NAMES,
  executeSlashCommand,
  HELP_LINES,
  parseCommand,
  type SlashDeps,
} from "../src/cli/slash.js";

function makeDeps(overrides: Partial<SlashDeps> = {}): SlashDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    sessionId: "session-1",
    model: "dashscope/test",
    sessions: [
      { id: "session-1", modifiedAt: "2026-12-06T10:00:00Z", messageCount: 4, title: "first" },
      { id: "session-2", modifiedAt: "2026-12-05T09:00:00Z", messageCount: 12 },
    ],
    skills: ["code-review"],
    mcpStatuses: ["connected\ttest-mcp\t2 tools"],
    planMode: false,
    permissionMode: "ask",
    startNewSession: () => { calls.push("new"); return "01a24fff-1234-789a-bcde-000000000001"; },
    resetContext: () => { calls.push("reset"); },
    attachSession: (id) => { calls.push(`attach:${id}`); return 7; },
    resumeLatest: () => { calls.push("resumeLatest"); return { id: "session-2", count: 12 }; },
    historyOf: () => [],
    costSummary: () => ({ runs: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalCost: 0, unpricedRuns: 0, legacyRuns: 0 }),
    recentCosts: () => [],
    availableModels: () => ["dashscope/test", "mock/mock"],
    switchModel: async (ref) => { calls.push(`model:${ref}`); },
    compact: async () => { calls.push("compact"); return true; },
    readEvents: () => [],
    requestExit: () => { calls.push("exit"); },
    ...overrides,
    calls,
  };
}

describe("斜杠命令解析", () => {
  it("普通文本不解析为命令", () => {
    expect(parseCommand("hello world")).toEqual({ argument: "hello world" });
    expect(parseCommand("  spaced  ")).toEqual({ argument: "spaced" });
  });

  it("命令名小写化，参数与命令分离", () => {
    expect(parseCommand("/HELP")).toEqual({ name: "/help", argument: "" });
    expect(parseCommand("/resume  session-2  ")).toEqual({ name: "/resume", argument: "session-2" });
    expect(parseCommand("/model dashscope/foo")).toEqual({ name: "/model", argument: "dashscope/foo" });
  });

  it("帮助文本覆盖所有已实现命令", () => {
    expect(COMMAND_NAMES.size).toBe(16);
    expect(COMMAND_NAMES.has("/metrics")).toBe(true);
    expect(COMMAND_NAMES.has("/cost")).toBe(true);
    expect(COMMAND_NAMES.has("/trace")).toBe(true);
    expect(COMMAND_NAMES.has("/context")).toBe(true);
    for (const name of COMMAND_NAMES) expect(name.startsWith("/")).toBe(true);
    expect(HELP_LINES.every((line) => line.startsWith("/"))).toBe(true);
  });
});

describe("斜杠命令执行", () => {
  it("/help 返回全部帮助行", async () => {
    const lines = await executeSlashCommand("/help", makeDeps());
    expect(lines).toEqual([...HELP_LINES]);
  });

  it("/exit 请求退出", async () => {
    const deps = makeDeps();
    expect(await executeSlashCommand("/exit", deps)).toEqual(["再见。"]);
    expect(deps.calls).toContain("exit");
  });

  it("/new 新建会话并清空上下文", async () => {
    const deps = makeDeps();
    const lines = await executeSlashCommand("/new", deps);
    expect(lines[0]).toContain("01a24fff");
    expect(deps.calls).toEqual(["new", "reset"]);
  });

  it("/clear 只清空上下文，不新建会话", async () => {
    const deps = makeDeps();
    await executeSlashCommand("/clear", deps);
    expect(deps.calls).toEqual(["reset"]);
  });

  it("/sessions 与 /resume 无参数列出会话", async () => {
    const deps = makeDeps();
    const lines = await executeSlashCommand("/sessions", deps);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("first");
    const resumeLines = await executeSlashCommand("/resume", deps);
    expect(resumeLines).toEqual(lines);
  });

  it("/continue 恢复当前目录最近会话", async () => {
    const deps = makeDeps();
    const lines = await executeSlashCommand("/continue", deps);
    expect(deps.calls).toContain("resumeLatest");
    expect(lines[0]).toContain("session-2");
    expect(lines[0]).toContain("12 条消息");
    expect(lines).toContain("（该会话没有可展示的对话文本）");
  });

  it("/continue 无会话时给出提示", async () => {
    const deps = makeDeps({ resumeLatest: () => undefined });
    const lines = await executeSlashCommand("/continue", deps);
    expect(lines[0]).toContain("还没有可恢复的会话");
  });

  it("/continue 已进入帮助与命令集合", () => {
    expect(COMMAND_NAMES.has("/continue")).toBe(true);
    expect(HELP_LINES.some((l) => l.startsWith("/continue"))).toBe(true);
  });

  it("/resume 带 id 时附件会话", async () => {
    const deps = makeDeps();
    const lines = await executeSlashCommand("/resume session-2", deps);
    expect(lines[0]).toContain("7 条消息");
    expect(deps.calls).toEqual(["attach:session-2"]);
  });

  it("/model 无参数列出可用模型，带参数切换", async () => {
    const deps = makeDeps();
    const listed = await executeSlashCommand("/model", deps);
    expect(listed[0]).toContain("dashscope/test");
    expect(listed).toHaveLength(3);
    const switched = await executeSlashCommand("/model mock/mock", deps);
    expect(switched[0]).toContain("mock/mock");
    expect(deps.calls).toEqual(["model:mock/mock"]);
  });

  it("/model 切换失败转为错误行，不抛出", async () => {
    const deps = makeDeps({
      switchModel: async () => { throw new Error("unknown model"); },
    });
    const lines = await executeSlashCommand("/model bad/model", deps);
    expect(lines[0]).toContain("错误: unknown model");
  });

  it("/skills /mcp /status 输出状态", async () => {
    const deps = makeDeps();
    expect((await executeSlashCommand("/skills", deps))[0]).toContain("code-review");
    expect((await executeSlashCommand("/mcp", deps))[0]).toContain("test-mcp");
    const status = await executeSlashCommand("/status", deps);
    expect(status.join(" ")).toContain("session-1");
    expect(status.join(" ")).toContain("ask");
  });

  it("/context 展示上下文统计，缺失快照时如实提示", async () => {
    const without = await executeSlashCommand("/context", makeDeps());
    expect(without.join(" ")).toContain("不可用");

    const deps = makeDeps({
      contextSnapshot: () => ({
        messageCount: 8, inputTokens: 1000, outputTokens: 200,
        cacheReadTokens: 0, cacheWriteTokens: 0,
        compactAboveTokens: 60000, skillCount: 2, mcpServerCount: 1, toolCount: 7,
      }),
    });
    const lines = await executeSlashCommand("/context", deps);
    expect(lines.join("\n")).toContain("消息数            8");
    expect(lines.join("\n")).toContain("不是字符数估算");
  });

  it("/compact 调用压缩器", async () => {
    const deps = makeDeps();
    const lines = await executeSlashCommand("/compact", deps);
    expect(lines[0]).toContain("已压缩");
    expect(deps.calls).toEqual(["compact"]);
  });

  it("/metrics 从事件计算并输出指标", async () => {
    const events = [
      { eventId: "r1:0", runId: "r1", sessionId: "s1", sequence: 0, at: 1000, type: "run_start" },
      { eventId: "r1:1", runId: "r1", sessionId: "s1", sequence: 1, at: 1100, type: "tool_end", name: "read", toolCallId: "t1", result: { content: "ok", isError: false }, durationMs: 5 },
      { eventId: "r1:2", runId: "r1", sessionId: "s1", sequence: 2, at: 1200, type: "usage_reported", usage: { inputTokens: 50, outputTokens: 10 }, toolCalls: 1, durationMs: 200, model: "mock" },
      { eventId: "r1:3", runId: "r1", sessionId: "s1", sequence: 3, at: 1400, type: "run_end", status: "completed", resultText: "done" },
    ];
    const deps = makeDeps({ readEvents: () => events as never });
    const lines = await executeSlashCommand("/metrics", deps);
    expect(lines[0]).toContain("1 runs");
    expect(lines.join("\n")).toContain("100.0%");
    expect(lines.join("\n")).toContain("in=50 out=10");
    expect(lines.join("\n")).toContain("read=1");
  });

  it("/cost 显示当前会话费用", async () => {
    const deps = makeDeps({
      costSummary: () => ({
        runs: 1, inputTokens: 1000, outputTokens: 100,
        cacheReadTokens: 10, cacheWriteTokens: 0, totalCost: 0.0014,
        unpricedRuns: 0, legacyRuns: 0,
      }),
      recentCosts: () => [{
        sessionId: "session-1", runId: "r1", at: Date.now(),
        model: "deepseek-v4.1-flash-1017",
        cost: {
          inputTokens: 1000, billableInputTokens: 1000, outputTokens: 100,
          cacheReadTokens: 10, cacheWriteTokens: 0,
          tier: "idle" as const, price: { input: 1, output: 4, cacheRead: 0.02 },
          inputCost: 0.001, outputCost: 0.0004, cacheReadCost: 0.0000002,
          cacheWriteCost: 0, totalCost: 0.0014, unpriced: false,
        },
      }],
    });
    const lines = await executeSlashCommand("/cost", deps);
    expect(lines[0]).toContain("当前会话");
    expect(lines.some((l) => l.includes("0.001400"))).toBe(true);
    expect(lines.some((l) => l.includes("cache=10"))).toBe(true);
  });

  it("/cost all 显示全部会话", async () => {
    const deps = makeDeps({
      costSummary: () => ({
        runs: 2, inputTokens: 2000, outputTokens: 200,
        cacheReadTokens: 0, cacheWriteTokens: 0, totalCost: 0.02,
        unpricedRuns: 1, legacyRuns: 0,
      }),
    });
    const lines = await executeSlashCommand("/cost all", deps);
    expect(lines[0]).toContain("全部会话");
  });

  it("/cost 无记录时给出提示", async () => {
    const lines = await executeSlashCommand("/cost", makeDeps());
    expect(lines[0]).toContain("还没有费用记录");
  });

  it("/metrics 无事件时给出提示", async () => {
    const lines = await executeSlashCommand("/metrics", makeDeps());
    expect(lines[0]).toContain("还没有可评估");
  });

  it("未知命令给出可行动提示", async () => {
    const lines = await executeSlashCommand("/unknown", makeDeps());
    expect(lines[0]).toContain("未知命令");
    expect(lines[0]).toContain("/help");
  });

  it("非斜杠输入返回空数组", async () => {
    expect(await executeSlashCommand("普通问题", makeDeps())).toEqual([]);
  });
});
