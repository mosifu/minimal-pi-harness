/**
 * 内核契约测试。
 *
 * 每个用例都用剧本模型 + 假工具驱动真实循环；不碰网络，不跨进程。
 * 断言分三层：终态 `RunResult`、事件序列、对话记录的拓扑
 * （有哪些消息、顺序如何）。
 */
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/contracts/events.js";
import type { AgentTool } from "../src/contracts/tool.js";
import { runAgent } from "../src/kernel/loop.js";
import { ToolRegistry } from "../src/kernel/registry.js";
import { scriptedModel } from "../src/model/mock.js";
import { userMessage, toolCallsOf } from "../src/contracts/messages.js";

function echoTool(): AgentTool {
  return {
    name: "echo",
    description: "Return the provided text.",
    readOnly: true,
    parameters: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    async execute(args) {
      return { content: String(args.text ?? "") };
    },
  };
}

function collector(): { events: AgentEvent[]; push: (event: AgentEvent) => void } {
  const events: AgentEvent[] = [];
  return { events, push: (event) => events.push(event) };
}

const baseTools = [echoTool()];

describe("agent loop", () => {
  it("streams text and terminates when the model stops calling tools", async () => {
    const model = scriptedModel([{ text: "Hello, yidao.", chunkSize: 4 }]);
    const { events, push } = collector();

    const result = await runAgent({
      runId: "run-1",
      context: { systemPrompt: "test", messages: [userMessage("hi")], tools: [] },
      tools: baseTools,
      streamFn: model.streamFn,
      hooks: { subscribe: push },
    });

    expect(result.status).toBe("completed");
    expect(result.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    const deltas = events.filter((event) => event.type === "message_delta");
    expect(deltas.length).toBeGreaterThan(1);
    expect(events.filter((event) => event.type === "turn_start")).toHaveLength(1);
    expect(events.at(-1)?.type).toBe("run_end");
    expect(events.at(-1)).toMatchObject({ status: "completed", resultText: "Hello, yidao." });
  });

  it("executes a tool call and feeds the result back for a second turn", async () => {
    const model = scriptedModel([
      { text: "Checking.", toolCalls: [{ name: "echo", arguments: { text: "ping" } }] },
      { text: "The tool said ping." },
    ]);
    const { events, push } = collector();

    const result = await runAgent({
      runId: "run-2",
      context: { systemPrompt: "test", messages: [userMessage("do it")], tools: [] },
      tools: baseTools,
      streamFn: model.streamFn,
      hooks: { subscribe: push },
    });

    expect(result.status).toBe("completed");
    expect(result.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    const assistant = result.messages[1]!;
    expect(toolCallsOf(assistant).map((call) => call.name)).toEqual(["echo"]);
    const toolMessage = result.messages[2]!;
    expect(toolMessage.role === "tool" && toolMessage.content.content).toBe("ping");

    const toolEvents = events.filter(
      (event) => event.type === "tool_start" || event.type === "tool_end",
    );
    expect(toolEvents.map((event) => event.type)).toEqual(["tool_start", "tool_end"]);
    expect(model.requests).toHaveLength(2);
    // 第二次请求必须包含工具结果——保证 assistant/tool 配对是循环的职责。
    expect(model.requests[1]!.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
    ]);
  });

  it("turns a policy block into an error tool result instead of executing", async () => {
    let executed = false;
    const guarded: AgentTool = {
      ...echoTool(),
      async execute() {
        executed = true;
        return { content: "should not run" };
      },
    };
    const model = scriptedModel([
      { toolCalls: [{ name: "echo", arguments: { text: "x" } }] },
      { text: "Understood, blocked." },
    ]);

    const result = await runAgent({
      runId: "run-3",
      context: { systemPrompt: "test", messages: [userMessage("go")], tools: [] },
      tools: [guarded],
      streamFn: model.streamFn,
      hooks: {
        beforeToolCall: () => ({ block: true, reason: "denied by test policy" }),
      },
    });

    expect(executed).toBe(false);
    const toolMessage = result.messages.find((message) => message.role === "tool");
    expect(toolMessage?.role === "tool" && toolMessage.content.isError).toBe(true);
    expect(toolMessage?.role === "tool" && toolMessage.content.content).toContain("denied by test policy");
  });

  it("aborts without committing a partial assistant message", async () => {
    const model = scriptedModel([
      { text: "a".repeat(200), chunkSize: 10, delayMs: 5 },
    ]);
    const controller = new AbortController();
    const { events, push } = collector();

    const result = await runAgent({
      runId: "run-4",
      context: { systemPrompt: "test", messages: [userMessage("hi")], tools: [] },
      tools: baseTools,
      streamFn: model.streamFn,
      signal: controller.signal,
      hooks: {
        subscribe: (event) => {
          push(event);
          if (event.type === "message_delta") controller.abort();
        },
      },
    });

    expect(result.status).toBe("aborted");
    expect(result.messages.map((message) => message.role)).toEqual(["user"]);
    expect(events.some((event) => event.type === "message_end")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "run_end", status: "aborted" });
  });

  it("fails predictably when the model spins without output", async () => {
    const model = scriptedModel([{ text: "" }]);
    const result = await runAgent({
      runId: "run-5",
      context: { systemPrompt: "test", messages: [userMessage("hi")], tools: [] },
      tools: baseTools,
      streamFn: model.streamFn,
    });

    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("no_progress");
  });

  it("enforces the iteration budget as a backstop, not as a completion judge", async () => {
    const model = scriptedModel([
      { toolCalls: [{ name: "echo", arguments: { text: "1" } }] },
      { toolCalls: [{ name: "echo", arguments: { text: "2" } }] },
    ]);
    const result = await runAgent({
      runId: "run-6",
      context: { systemPrompt: "test", messages: [userMessage("loop")], tools: [] },
      tools: baseTools,
      streamFn: model.streamFn,
      budget: { maxIterations: 2 },
    });

    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("budget_iterations");
  });

  it("reports a provider error carried inside the stream (contract: no throw)", async () => {
    const model = scriptedModel([
      { error: { code: "rate_limited", message: "429 slow down", retryable: true } },
    ]);
    const result = await runAgent({
      runId: "run-7",
      context: { systemPrompt: "test", messages: [userMessage("hi")], tools: [] },
      tools: baseTools,
      streamFn: model.streamFn,
      budget: { maxRetries: 0 },
    });

    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("rate_limited");
    expect(result.messages.at(-1)?.role).toBe("assistant");
  });

  it("marks truncated tool arguments as not executed", async () => {
    let executed = false;
    const tool: AgentTool = {
      ...echoTool(),
      async execute() {
        executed = true;
        return { content: "ran" };
      },
    };
    const model = scriptedModel([
      { toolCalls: [{ name: "echo", arguments: { text: "x" } }], stopReason: "length" },
      { text: "retry smaller" },
    ]);
    const result = await runAgent({
      runId: "run-8",
      context: { systemPrompt: "test", messages: [userMessage("go")], tools: [] },
      tools: [tool],
      streamFn: model.streamFn,
    });

    expect(executed).toBe(false);
    const toolMessage = result.messages.find((message) => message.role === "tool");
    expect(toolMessage?.role === "tool" && toolMessage.content.content).toContain("output token limit");
  });

  it("stamps every event with a monotonic sequence starting at zero", async () => {
    const model = scriptedModel([{ text: "ok" }]);
    const { events, push } = collector();
    await runAgent({
      runId: "run-9",
      context: { systemPrompt: "test", messages: [userMessage("hi")], tools: [] },
      tools: baseTools,
      streamFn: model.streamFn,
      hooks: { subscribe: push },
    });

    expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index));
  });

  it("reports usage and tool-call count exactly once at termination", async () => {
    const model = scriptedModel([
      { toolCalls: [{ name: "echo", arguments: { text: "x" } }] },
      { text: "done" },
    ]);
    const { events, push } = collector();
    const result = await runAgent({
      runId: "run-10",
      context: { systemPrompt: "test", messages: [userMessage("hi")], tools: [] },
      tools: baseTools,
      streamFn: model.streamFn,
      hooks: { subscribe: push },
    });

    const usageEvents = events.filter((event) => event.type === "usage_reported");
    expect(usageEvents).toHaveLength(1);
    expect(usageEvents[0]).toMatchObject({ toolCalls: 1, model: "mock" });
    expect(result.toolCalls).toBe(1);
    expect(events.at(-1)?.type).toBe("run_end");
  });

  it("refuses calls beyond the tool budget and fails with budget_tools", async () => {
    let executed = 0;
    const tool: AgentTool = {
      ...echoTool(),
      async execute() {
        executed += 1;
        return { content: "ok" };
      },
    };
    const model = scriptedModel([
      {
        toolCalls: [
          { name: "echo", arguments: { text: "1" } },
          { name: "echo", arguments: { text: "2" } },
        ],
      },
    ]);

    const result = await runAgent({
      runId: "run-11",
      context: { systemPrompt: "test", messages: [userMessage("hi")], tools: [] },
      tools: [tool],
      streamFn: model.streamFn,
      budget: { maxToolCalls: 1 },
    });

    expect(executed).toBe(1);
    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("budget_tools");
  });

  it("retries a retryable failure only before any output was streamed", async () => {
    const model = scriptedModel([
      { error: { code: "rate_limited", message: "429 slow down", retryable: true } },
      { text: "recovered" },
    ]);
    const result = await runAgent({
      runId: "run-12",
      context: { systemPrompt: "test", messages: [userMessage("hi")], tools: [] },
      tools: baseTools,
      streamFn: model.streamFn,
      budget: { maxRetries: 1 },
    });

    expect(result.status).toBe("completed");
    expect(model.requests).toHaveLength(2);
    expect(result.messages.at(-1)?.role).toBe("assistant");
  });

  it("treats whitespace-only output as no progress", async () => {
    const model = scriptedModel([{ text: "   \n\t  " }]);
    const result = await runAgent({
      runId: "run-13",
      context: { systemPrompt: "test", messages: [userMessage("hi")], tools: [] },
      tools: baseTools,
      streamFn: model.streamFn,
    });

    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("no_progress");
  });

  it("fails when an adapter ends without a done event", async () => {
    const streamFn = async function* () {
      yield { type: "text_delta" as const, text: "partial answer" };
    };

    const result = await runAgent({
      runId: "run-14",
      context: { systemPrompt: "test", messages: [userMessage("hi")], tools: [] },
      tools: baseTools,
      streamFn,
    });

    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("runtime_error");
    expect(result.error?.message).toContain("without a `done` event");
  });
});

describe("tool registry", () => {
  it("preserves insertion order", () => {
    const registry = new ToolRegistry();
    registry.register({ ...echoTool(), name: "b" });
    registry.register({ ...echoTool(), name: "a" });
    expect(registry.list().map((tool) => tool.name)).toEqual(["b", "a"]);
  });

  it("fails fast on duplicate names instead of shadowing", () => {
    const registry = new ToolRegistry();
    registry.register(echoTool());
    expect(() => registry.register(echoTool())).toThrow(/Duplicate tool name/);
  });
});
