import { describe, expect, it } from "vitest";
import { completeCommand, navigateHistory, pushHistory } from "../src/cli/completion.js";

describe("斜杠命令补全", () => {
  it("唯一前缀补全为完整命令", () => {
    const result = completeCommand("/cos");
    expect(result.text).toBe("/cost");
    expect(result.candidates).toEqual([]);
  });

  it("多候选补全到最长公共前缀并列出候选", () => {
    const result = completeCommand("/c");
    expect(result.text.length).toBeGreaterThan(1);
    expect(result.candidates.length).toBeGreaterThan(1);
    expect(result.candidates.every((c) => c.startsWith("/c"))).toBe(true);
  });

  it("普通输入不被改动", () => {
    expect(completeCommand("帮我看看代码")).toEqual({ text: "帮我看看代码", candidates: [] });
    expect(completeCommand("/cost all").text).toBe("/cost all");
  });

  it("无匹配时保持原样", () => {
    expect(completeCommand("/zzz")).toEqual({ text: "/zzz", candidates: [] });
  });
});

describe("输入历史导航", () => {
  const history = ["第一条", "第二条", "第三条"];

  it("向上从最新开始", () => {
    const r = navigateHistory(history, -1, "prev", "草稿");
    expect(r.text).toBe("第三条");
    expect(r.cursor).toBe(2);
  });

  it("连续向上到最旧后停住", () => {
    let r = navigateHistory(history, -1, "prev", "草稿");
    r = navigateHistory(history, r.cursor, "prev", "草稿");
    r = navigateHistory(history, r.cursor, "prev", "草稿");
    r = navigateHistory(history, r.cursor, "prev", "草稿");
    expect(r.text).toBe("第一条");
    expect(r.cursor).toBe(0);
  });

  it("向下越过最新时恢复草稿", () => {
    const r = navigateHistory(history, 2, "next", "草稿");
    expect(r.text).toBe("草稿");
    expect(r.cursor).toBe(-1);
  });

  it("空历史时保持草稿", () => {
    expect(navigateHistory([], -1, "prev", "草稿")).toEqual({ text: "草稿", cursor: -1 });
  });
});

describe("历史追加", () => {
  it("去重且保留顺序，上限 100", () => {
    let h: string[] = [];
    for (let i = 0; i < 105; i++) h = pushHistory(h, `任务${i}`);
    expect(h).toHaveLength(100);
    expect(h[99]).toBe("任务104");
  });

  it("重复命令只保留最新一条", () => {
    const h = pushHistory(["A", "B", "A"], "A");
    expect(h).toEqual(["B", "A"]);
  });

  it("空输入不入历史", () => {
    expect(pushHistory(["A"], "   ")).toEqual(["A"]);
  });
});
