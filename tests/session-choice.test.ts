import type { SessionSummary } from "../src/session/storage.js";
import { describe, expect, it } from "vitest";
import { parseSessionChoice, renderSessionChoices } from "../src/cli/session-choice.js";

const summary = (id: string, title: string, msgs: number): SessionSummary => ({
  id,
  createdAt: "2026-12-06T06:00:00Z",
  modifiedAt: "2026-12-06T14:39:00Z",
  cwd: "/workspace",
  model: "mock",
  title,
  messageCount: msgs,
});

describe("会话候选渲染", () => {
  it("用 title 作为可辨识标签", () => {
    const lines = renderSessionChoices([
      summary("id1", "给我在当前目录下，写一个python程序来实现冒泡排序", 16),
      summary("id2", "读取 README", 4),
    ]);
    expect(lines[0]).toContain("多个会话");
    expect(lines[1]).toContain("冒泡排序");
    expect(lines[1]).toContain("16 msgs");
    expect(lines[2]).toContain("读取 README");
    expect(lines.at(-1)).toContain("直接回车选第 1 个");
  });

  it("??? 标题回退为无标题", () => {
    const lines = renderSessionChoices([summary("id1", "???", 4)]);
    expect(lines[1]).toContain("(无标题)");
  });
});

describe("选择解析", () => {
  const cases: Array<[string, number, number | undefined]> = [
    ["", 3, 0],          // 直接回车选第一个
    ["1", 3, 0],
    ["2", 3, 1],
    ["3", 3, 2],
    [" 2 ", 3, 1],       // 容忍空格
    ["0", 3, undefined], // 越界
    ["4", 3, undefined],
    ["abc", 3, undefined],
    ["1", 0, undefined], // 无候选
  ];

  it.each(cases)("输入 %j / 候选 %i → %s", (input, count, expected) => {
    expect(parseSessionChoice(input, count)).toBe(expected);
  });
});
