import { describe, expect, it } from "vitest";
import { textDelta, messageText, modelFailure } from "../src/pi/runtime.js";

describe("流式文本增量", () => {
  it("同一条消息返回新增部分", () => {
    expect(textDelta("", "你好")).toBe("你好");
    expect(textDelta("你好", "你好世界")).toBe("世界");
  });

  it("新消息比上一条短时整段返回，不再丢回答", () => {
    // 这是用户报告的 bug：上一轮文本很长，下一轮回答很短。
    expect(textDelta("上一轮很长的回答内容", "短答")).toBe("短答");
    expect(textDelta("abcdef", "abc")).toBe("abc");
  });

  it("不同前缀的新消息整段返回", () => {
    expect(textDelta("foo", "bar")).toBe("bar");
  });

  it("无变化或空文本返回空串", () => {
    expect(textDelta("same", "same")).toBe("");
    expect(textDelta("abc", "")).toBe("");
    expect(textDelta("", "")).toBe("");
  });
});

describe("从消息提取文本", () => {
  it("只取 text 块，忽略 toolCall 与 thinking", () => {
    const message = {
      role: "assistant",
      content: [
        { type: "text", text: "答案" },
        { type: "toolCall", id: "c1", name: "ls", arguments: {} },
        { type: "thinking", thinking: "内部推理" },
      ],
    };
    expect(messageText(message as never)).toBe("答案");
  });

  it("非数组内容返回空串", () => {
    expect(messageText({ role: "assistant", content: "纯字符串" } as never)).toBe("");
  });
});

describe("模型错误终态", () => {
  it("stopReason=error 时返回 errorMessage", () => {
    const message = {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: "402 Insufficient Balance",
    };
    expect(modelFailure(message as never)).toBe("402 Insufficient Balance");
  });

  it("error 但无详情时给兜底说明", () => {
    expect(modelFailure({ stopReason: "error", content: [] } as never)).toBe("provider error");
  });

  it("正常消息不产生错误", () => {
    expect(modelFailure({ stopReason: "stop", content: [] } as never)).toBeUndefined();
  });
});
