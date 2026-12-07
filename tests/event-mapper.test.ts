import { describe, expect, it } from "vitest";
import type { AgentEvent as PiEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import {
  createMapperState,
  mapPiEvent,
  messageText,
  modelFailure,
  textDelta,
} from "../src/pi/event-mapper.js";

/** 构造 assistant 消息，支持 usage / stopReason / errorMessage。 */
function assistant(text: string, extra: Record<string, unknown> = {}): AgentMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    timestamp: 0,
    ...extra,
  } as unknown as AgentMessage;
}

/** 构造 toolResult 消息——它的文本绝不能进入模型回答。 */
function toolResult(text: string): AgentMessage {
  return { role: "toolResult", content: [{ type: "text", text }], timestamp: 0 } as unknown as AgentMessage;
}

function event(type: string, payload: Record<string, unknown> = {}): PiEvent {
  return { type, ...payload } as PiEvent;
}

describe("Pi 事件映射", () => {
  it("turn_start / turn_end 映射为产品事件", () => {
    const state = createMapperState();
    expect(mapPiEvent(event("turn_start"), state)[0]).toMatchObject({ type: "turn_start" });
    expect(mapPiEvent(event("turn_end"), state)[0]).toMatchObject({ type: "turn_end" });
  });

  it("message_start 重置增量基准", () => {
    const state = createMapperState();
    state.lastAssistantText = "上一轮很长的回答";
    mapPiEvent(event("message_start"), state);
    expect(state.lastAssistantText).toBe("");
  });

  it("流式增量按前缀切分", () => {
    const state = createMapperState();
    mapPiEvent(event("message_start"), state);
    const a = mapPiEvent(event("message_update", { message: assistant("你好") }), state);
    const b = mapPiEvent(event("message_update", { message: assistant("你好世界") }), state);
    expect(a).toEqual([{ type: "message_delta", turn: 0, delta: "你好" }]);
    expect(b).toEqual([{ type: "message_delta", turn: 0, delta: "世界" }]);
    expect(state.lastAssistantText).toBe("你好世界");
  });

  it("新消息文本变短时整段发出，不产生空串（FIX-001 回归）", () => {
    const state = createMapperState();
    state.lastAssistantText = "上一轮很长的回答";
    const bodies = mapPiEvent(event("message_update", { message: assistant("短") }), state);
    expect(bodies).toEqual([{ type: "message_delta", turn: 0, delta: "短" }]);
  });

  it("toolResult 的消息文本不进入回答（FIX-003 回归）", () => {
    const state = createMapperState();
    const bodies = mapPiEvent(event("message_end", { message: toolResult("工具输出") }), state);
    expect(bodies).toEqual([]);
    expect(state.lastAssistantText).toBe("");
  });

  it("message_end 只在 assistant 上补发遗漏文本", () => {
    const state = createMapperState();
    const bodies = mapPiEvent(event("message_end", { message: assistant("完整回答") }), state);
    expect(bodies).toEqual([
      { type: "message_delta", turn: 0, delta: "完整回答" },
      { type: "message_end", turn: 0, message: assistant("完整回答") },
    ]);
  });

  it("assistant 消息的 usage 被累积", () => {
    const state = createMapperState();
    mapPiEvent(event("message_end", {
      message: assistant("a", { usage: { input: 100, output: 20 } }),
    }), state);
    mapPiEvent(event("message_end", {
      message: assistant("b", { usage: { input: 50, output: 10 } }),
    }), state);
    expect(state.inputTokens).toBe(150);
    expect(state.outputTokens).toBe(30);
  });

  it("BUG-R5-001 回归：cacheRead/cacheWrite 从 SDK usage 映射到状态", () => {
    const state = createMapperState();
    mapPiEvent(event("message_end", {
      message: assistant("a", {
        usage: { input: 545, output: 65, cacheRead: 1536, cacheWrite: 0 },
      }),
    }), state);
    mapPiEvent(event("message_end", {
      message: assistant("b", {
        usage: { input: 100, output: 20, cacheRead: 50, cacheWrite: 30 },
      }),
    }), state);
    expect(state.inputTokens).toBe(645);
    expect(state.outputTokens).toBe(85);
    expect(state.cacheReadTokens).toBe(1586);
    expect(state.cacheWriteTokens).toBe(30);
  });

  it("provider 未报告缓存字段时保持 undefined，不伪装成 0", () => {
    const state = createMapperState();
    mapPiEvent(event("message_end", {
      message: assistant("a", { usage: { input: 10, output: 5 } }),
    }), state);
    expect(state.cacheReadTokens).toBeUndefined();
    expect(state.cacheWriteTokens).toBeUndefined();
  });

  it("错误终态记录原因但不伪造回答（FIX-004 回归）", () => {
    const state = createMapperState();
    const bodies = mapPiEvent(event("message_end", {
      message: assistant("", { stopReason: "error", errorMessage: "Request timed out" }),
    }), state);
    expect(bodies).toEqual([{ type: "message_end", turn: 0, message: assistant("", { stopReason: "error", errorMessage: "Request timed out" }) }]);
    expect(state.status).toBe("failed");
    expect(state.modelError).toBe("Request timed out");
  });

  it("error 无详情时给出兜底说明", () => {
    const state = createMapperState();
    mapPiEvent(event("message_end", { message: assistant("", { stopReason: "error" }) }), state);
    expect(state.modelError).toBe("provider error");
  });

  it("工具执行映射并计入调用数", () => {
    const state = createMapperState();
    const start = mapPiEvent(event("tool_execution_start", {
      toolCallId: "t1", toolName: "ls", args: { path: "." },
    }), state);
    const end = mapPiEvent(event("tool_execution_end", {
      toolCallId: "t1", toolName: "ls",
      result: { content: [{ type: "text", text: "ok" }] }, isError: false,
    }), state);
    expect(start[0]).toMatchObject({ type: "tool_start", name: "ls", toolCallId: "t1" });
    expect(end[0]).toMatchObject({ type: "tool_end", name: "ls" });
    expect((end[0] as { result: { content: string } }).result.content).toBe("ok");
    expect(state.toolCalls).toBe(1);
  });

  it("工具无输出时给出占位文本", () => {
    const state = createMapperState();
    const bodies = mapPiEvent(event("tool_execution_end", {
      toolCallId: "t2", toolName: "echo", result: {}, isError: false,
    }), state);
    expect((bodies[0] as { result: { content: string } }).result.content).toBe("(no output)");
  });

  it("未识别事件不产生产品事件", () => {
    const state = createMapperState();
    expect(mapPiEvent(event("unknown_event"), state)).toEqual([]);
  });
});

describe("事件映射纯函数", () => {
  it("textDelta 边界", () => {
    expect(textDelta("", "abc")).toBe("abc");
    expect(textDelta("abc", "abc")).toBe("");
    expect(textDelta("abc", "abcd")).toBe("d");
    expect(textDelta("abcd", "abc")).toBe("abc");
  });

  it("modelFailure 只在 error 终态产生", () => {
    expect(modelFailure(assistant("ok", { stopReason: "stop" }))).toBeUndefined();
    expect(modelFailure(assistant("", { stopReason: "error", errorMessage: "boom" }))).toBe("boom");
  });

  it("messageText 忽略非文本块", () => {
    const mixed = {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "secret" },
        { type: "text", text: "visible" },
        { type: "toolCall", name: "ls" },
      ],
    } as unknown as AgentMessage;
    expect(messageText(mixed)).toBe("visible");
    expect(messageText({ role: "assistant" } as AgentMessage)).toBe("");
  });
});
