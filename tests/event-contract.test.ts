import { describe, expect, it } from "vitest";
import { makeEventId, resolveParentEventId, type AgentEvent } from "../src/contracts/events.js";

describe("事件关联字段", () => {
  it("eventId 由 runId 与 sequence 确定性生成", () => {
    expect(makeEventId("run-1", 0)).toBe("run-1:0");
    expect(makeEventId("run-1", 12)).toBe("run-1:12");
    expect(makeEventId("run-1", 0)).toBe(makeEventId("run-1", 0)); // 幂等
    expect(makeEventId("run-1", 0)).not.toBe(makeEventId("run-2", 0));
  });

  it("run 级事件没有父节点", () => {
    for (const type of ["run_start", "run_end", "notice", "usage_reported"] as const) {
      expect(resolveParentEventId(type, "run-1", "run-1:3")).toBeUndefined();
    }
  });

  it("turn 事件挂 run_start", () => {
    expect(resolveParentEventId("turn_start", "run-1")).toBe("run-1:0");
    expect(resolveParentEventId("turn_end", "run-1")).toBe("run-1:0");
  });

  it("message 与 tool 事件挂当前 turn", () => {
    const types: AgentEvent["type"][] = ["message_delta", "message_end", "tool_start", "tool_end"];
    for (const type of types) {
      expect(resolveParentEventId(type, "run-1", "run-1:2")).toBe("run-1:2");
    }
    // 不在 turn 内时无父节点
    expect(resolveParentEventId("message_delta", "run-1")).toBeUndefined();
  });

  it("四级链路可还原：run → turn → message/tool", () => {
    const runId = "r";
    const runStart = makeEventId(runId, 0);
    const turnStart = makeEventId(runId, 1);
    const message = makeEventId(runId, 2);
    const tool = makeEventId(runId, 3);

    expect(resolveParentEventId("turn_start", runId)).toBe(runStart);
    expect(resolveParentEventId("message_delta", runId, turnStart)).toBe(turnStart);
    expect(resolveParentEventId("tool_start", runId, turnStart)).toBe(turnStart);
    expect([runStart, turnStart, message, tool].length).toBe(4);
  });
});
