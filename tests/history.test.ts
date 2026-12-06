import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { describe, expect, it } from "vitest";
import { messageText, renderHistory } from "../src/cli/history.js";

const msg = (role: string, content: unknown) =>
  ({ role, content }) as AgentMessage;

describe("消息文本提取", () => {
  it("提取 text 内容块", () => {
    expect(messageText(msg("user", [{ type: "text", text: "你好" }]))).toBe("你好");
  });

  it("兼容字符串 content", () => {
    expect(messageText(msg("user", "直接文本"))).toBe("直接文本");
  });

  it("忽略工具调用与工具结果", () => {
    const content = [
      { type: "toolCall", id: "t1", name: "read", arguments: {} },
      { type: "toolResult", content: [{ type: "text", text: "结果" }] },
    ];
    expect(messageText(msg("assistant", content))).toBe("");
  });

  it("拼接多个文本块", () => {
    expect(messageText(msg("assistant", [
      { type: "text", text: "第一段" },
      { type: "text", text: "第二段" },
    ]))).toBe("第一段\n第二段");
  });
});

describe("历史渲染", () => {
  it("按角色展示 user 与 assistant 文本", () => {
    const lines = renderHistory([
      msg("user", [{ type: "text", text: "写个冒泡排序" }]),
      msg("assistant", [{ type: "text", text: "已完成排序文件" }]),
      msg("toolResult", [{ type: "text", text: "工具结果不该显示" }]),
    ]);
    expect(lines[0]).toBe("--- 历史对话 ---");
    expect(lines.some((l) => l.includes("> 写个冒泡排序"))).toBe(true);
    expect(lines.some((l) => l.includes("已完成排序文件"))).toBe(true);
    expect(lines.some((l) => l.includes("工具结果不该显示"))).toBe(false);
    expect(lines.at(-1)).toBe("--- 历史结束 ---");
  });

  it("多行文本使用缩进保持可读", () => {
    const lines = renderHistory([msg("user", [{ type: "text", text: "第一行\n第二行" }])]);
    expect(lines).toContain("> 第一行\n  第二行");
  });

  it("无可展示文本时给出提示", () => {
    expect(renderHistory([])).toEqual(["（该会话没有可展示的对话文本）"]);
  });
});
