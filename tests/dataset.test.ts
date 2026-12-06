import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  compareReports,
  judgeCase,
  loadDataset,
  runDataset,
  type EvalCase,
} from "../src/evaluation/dataset.js";

const tempFiles: string[] = [];
afterEach(() => {
  for (const file of tempFiles) {
    try { fs.unlinkSync(file); } catch { /* 已删除 */ }
  }
  tempFiles.length = 0;
});

describe("用例判定", () => {
  it("非 completed 直接失败", () => {
    expect(judgeCase({ id: "1", prompt: "x" }, { status: "failed", resultText: "x" }).pass).toBe(false);
    expect(judgeCase({ id: "1", prompt: "x" }, { status: "aborted", resultText: "x" }).pass).toBe(false);
  });

  it("无 expectText 时只检查终态", () => {
    const verdict = judgeCase({ id: "1", prompt: "x" }, { status: "completed", resultText: "anything" });
    expect(verdict.pass).toBe(true);
    expect(verdict.reason).toContain("status=completed");
  });

  it("有 expectText 时必须包含", () => {
    const c: EvalCase = { id: "1", prompt: "x", expectText: "收到" };
    expect(judgeCase(c, { status: "completed", resultText: "已收到" }).pass).toBe(true);
    const fail = judgeCase(c, { status: "completed", resultText: "没有" });
    expect(fail.pass).toBe(false);
    expect(fail.reason).toContain("收到");
  });
});

describe("数据集运行", () => {
  const cases: EvalCase[] = [
    { id: "a", prompt: "任务A", expectText: "OK" },
    { id: "b", prompt: "任务B" },
  ];

  it("逐条执行并汇总 passRate", async () => {
    const report = await runDataset(cases, {
      version: "v1",
      run: async (prompt) => ({
        status: "completed",
        resultText: prompt === "任务A" ? "OK" : "something",
        durationMs: 100,
        inputTokens: 10,
        outputTokens: 5,
        toolCalls: 1,
      }),
    });
    expect(report.cases).toHaveLength(2);
    expect(report.passRate).toBe(1);
    expect(report.version).toBe("v1");
    expect(report.metrics.totalToolCalls).toBe(2);
    expect(report.metrics.avgDurationMs).toBe(100);
  });

  it("失败用例计入 passRate", async () => {
    const report = await runDataset(cases, {
      version: "v1",
      run: async () => ({ status: "failed", resultText: "", durationMs: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0 }),
    });
    expect(report.passRate).toBe(0);
    expect(report.metrics.failed).toBe(2);
    expect(report.metrics.successRate).toBe(0);
  });

  it("空数据集返回 0 passRate 不产生 NaN", async () => {
    const report = await runDataset([], { version: "v1", run: async () => { throw new Error("不应调用"); } });
    expect(report.passRate).toBe(0);
    expect(Number.isNaN(report.metrics.avgDurationMs)).toBe(false);
  });
});

describe("数据集文件读取", () => {
  it("读取合法 JSONL 并跳过坏行与缺字段", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qa-dataset-"));
    const file = path.join(dir, "d.jsonl");
    tempFiles.push(file);
    fs.writeFileSync(file, [
      JSON.stringify({ id: "a", prompt: "任务A", expectText: "OK" }),
      "坏行",
      JSON.stringify({ id: "b" }), // 缺 prompt
      "",
      JSON.stringify({ id: "c", prompt: "任务C", description: "描述" }),
    ].join("\n"), "utf8");
    const cases = loadDataset(file);
    expect(cases.map((c) => c.id)).toEqual(["a", "c"]);
    expect(cases[0].expectText).toBe("OK");
    try { fs.rmdirSync(dir); } catch { /* 忽略 */ }
  });
});

describe("版本对比", () => {
  const baseCases: EvalCase[] = [{ id: "a", prompt: "任务A", expectText: "OK" }];

  it("列出 passRate 与用例级变化", async () => {
    const before = await runDataset(baseCases, {
      version: "v1",
      run: async () => ({ status: "completed", resultText: "OK", durationMs: 100, inputTokens: 10, outputTokens: 5, toolCalls: 1 }),
    });
    const after = await runDataset(baseCases, {
      version: "v2",
      run: async () => ({ status: "failed", resultText: "", durationMs: 200, inputTokens: 20, outputTokens: 10, toolCalls: 2 }),
    });
    const lines = compareReports(before, after);
    expect(lines[0]).toContain("v1 → v2");
    expect(lines[1]).toContain("100.0% → 0.0%");
    expect(lines.some((l) => l.includes("a: PASS → FAIL"))).toBe(true);
    expect(lines.some((l) => l.includes("tokens in/out: 10/5 → 20/10"))).toBe(true);
  });

  it("缺失用例被标记", async () => {
    const before = await runDataset(baseCases, {
      version: "v1",
      run: async () => ({ status: "completed", resultText: "OK", durationMs: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0 }),
    });
    const after = await runDataset([], { version: "v2", run: async () => { throw new Error("不应调用"); } });
    expect(compareReports(before, after).some((l) => l.includes("missing in after"))).toBe(true);
  });
});
