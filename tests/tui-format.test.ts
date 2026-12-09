import { describe, expect, it } from "vitest";
import { compactArgs, formatLine, formatStatusBar } from "../src/tui/format.js";
import { isNoiseLine } from "../src/tui/format.js";

describe("Claude Code 风格行映射", () => {
  it("用户输入用 > 标记，模型回答无标签", () => {
    expect(formatLine({ id: "1", speaker: "you", text: "写个排序" })).toMatchObject({
      marker: "> ", text: "写个排序",
    });
    expect(formatLine({ id: "2", speaker: "assistant", text: "好的" })).toMatchObject({
      marker: "", text: "好的",
    });
  });

  it("工具调用转成 ● name(args) 紧凑形式", () => {
    const line = formatLine({
      id: "3", speaker: "tool", text: '$ read {"path":"src/a.ts"}',
    });
    expect(line.marker).toBe("● ");
    expect(line.text).toBe("read(path=src/a.ts)");
    expect(line.bold).toBe(true);
  });

  it("多参数工具行不换行", () => {
    const line = formatLine({
      id: "4", speaker: "tool", text: '$ edit {"path":"a.ts","old":"x","new":"y"}',
    });
    expect(line.text).not.toContain("\n");
    expect(line.text).toContain("path=a.ts");
  });

  it("工具结果用 └ 缩进，错误标红", () => {
    const ok = formatLine({ id: "5", speaker: "tool", text: "✓ done" });
    expect(ok.marker).toBe("  └ ");
    const err = formatLine({ id: "6", speaker: "tool", text: "✗ failed", isError: true });
    expect(err.textColor).toBe("red");
  });

  it("终态行压成暗灰，不打断阅读", () => {
    expect(formatLine({ id: "7", speaker: "system", text: "[completed]" }).textColor).toBe("gray");
  });
});

describe("参数压缩", () => {
  it("去引号与花括号", () => {
    expect(compactArgs('{"text":"hello"}')).toBe("text=hello");
  });

  it("非字符串值保留 JSON 表示", () => {
    expect(compactArgs('{"limit":5}')).toBe("limit=5");
  });

  it("坏 JSON 截断返回原串", () => {
    expect(compactArgs("{bad")).toBe("{bad");
  });
});

describe("底部状态栏", () => {
  it("单行包含模型、模式、上下文进度、费用", () => {
    const bar = formatStatusBar("dashscope/model", "ask", 42, "¥0.001234");
    expect(bar).toContain("dashscope/model");
    expect(bar).toContain("ask");
    expect(bar).toContain("42%");
    expect(bar).toContain("¥0.001234");
    expect(bar).not.toContain("\n");
  });

  it("百分比越界被夹到 0-100", () => {
    expect(formatStatusBar("m", "ask", -5, "¥0")).toContain("0%");
    expect(formatStatusBar("m", "ask", 150, "¥0")).toContain("100%");
  });

  it("低占用至少显示一格进度条，避免误以为失效", () => {
    const bar = formatStatusBar("m", "ask", 0.1, "¥0");
    expect(bar).toContain("█░░░░░░░░░");
    expect(bar).toContain("<1%");
  });

  it("隐藏内部终态行，不占据终端空间", () => {
    expect(isNoiseLine({ id: "1", speaker: "system", text: "[completed]" })).toBe(true);
    expect(isNoiseLine({ id: "2", speaker: "system", text: "会话已保存" })).toBe(false);
    expect(isNoiseLine({ id: "3", speaker: "assistant", text: "[completed]" })).toBe(false);
  });
});
