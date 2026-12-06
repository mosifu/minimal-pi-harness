import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import fsPromises from "node:fs/promises";
import { compareReportsFromFile, outcomeFromEvents, runEval } from "../src/evaluation/cli.js";
import type { AgentEvent } from "../src/contracts/events.js";

const tempFiles: string[] = [];
afterEach(() => {
  for (const file of tempFiles) {
    try { fs.unlinkSync(file); } catch { /* 忽略 */ }
  }
  tempFiles.length = 0;
});

function ev(seq: number, type: AgentEvent["type"], extra: Record<string, unknown> = {}): AgentEvent {
  return { eventId: `r:${seq}`, runId: "r", sessionId: "s", sequence: seq, at: 1000 + seq, type, ...extra } as AgentEvent;
}

function writeDataset(lines: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qa-eval-"));
  const file = path.join(dir, "d.jsonl");
  fs.writeFileSync(file, lines.join("\n"), "utf8");
  tempFiles.push(file);
  return file;
}

describe("从事件提取结果", () => {
  it("取 run_end 与 usage_reported 字段", () => {
    const events = [
      ev(0, "run_start"),
      ev(1, "usage_reported", { usage: { inputTokens: 10, outputTokens: 3 }, toolCalls: 2, durationMs: 50, model: "m" }),
      ev(2, "run_end", { status: "completed", resultText: "OK" }),
    ];
    expect(outcomeFromEvents(events)).toEqual({
      status: "completed", resultText: "OK", durationMs: 50,
      inputTokens: 10, outputTokens: 3, toolCalls: 2,
    });
  });

  it("事件不足时返回安全默认值", () => {
    expect(outcomeFromEvents([]).status).toBe("running");
    expect(outcomeFromEvents([]).resultText).toBe("");
  });
});

describe("数据集评估运行", () => {
  function makeDeps(eventsPerRun: AgentEvent[][]) {
    const all: AgentEvent[] = [];
    const runtime = {
      agent: { reset: () => {} },
      prompt: async () => ({ status: "completed", eventCount: 1 }),
    };
    const session = {
      readEvents: () => [...all],
    };
    let index = 0;
    (runtime.prompt as unknown as { _events: AgentEvent[][] })._events = eventsPerRun;
    // 每次 prompt 把对应事件追加进 session 日志
    const original = runtime.prompt;
    runtime.prompt = async () => {
      const chunk = eventsPerRun[index++] ?? [];
      all.push(...chunk);
      return original();
    };
    return { runtime: runtime as never, session: session as never };
  }

  it("逐 case 隔离事件，正确汇总 passRate", async () => {
    const file = writeDataset([
      JSON.stringify({ id: "a", prompt: "任务A", expectText: "OK" }),
      JSON.stringify({ id: "b", prompt: "任务B" }),
    ]);
    const deps = makeDeps([
      [
        ev(0, "run_start"),
        ev(1, "usage_reported", { usage: { inputTokens: 5, outputTokens: 2 }, toolCalls: 1, durationMs: 10, model: "m" }),
        ev(2, "run_end", { status: "completed", resultText: "OK" }),
      ],
      [
        ev(0, "run_start"),
        ev(1, "usage_reported", { usage: { inputTokens: 6, outputTokens: 3 }, toolCalls: 2, durationMs: 20, model: "m" }),
        ev(2, "run_end", { status: "completed", resultText: "其他" }),
      ],
    ]);
    const lines: string[] = [];
    const report = await runEval(file, "v1", { ...deps, output: (l) => lines.push(l) });
    expect(report.cases).toHaveLength(2);
    expect(report.passRate).toBe(1); // b 无 expectText，completed 即 pass
    expect(report.cases[0].resultText).toBe("OK");
    expect(report.cases[1].resultText).toBe("其他");
    expect(report.metrics.totalInputTokens).toBe(11);
  });

  it("多 case 事件不串台", async () => {
    const file = writeDataset([
      JSON.stringify({ id: "a", prompt: "A" }),
      JSON.stringify({ id: "b", prompt: "B", expectText: "B-OK" }),
    ]);
    const deps = makeDeps([
      [
        ev(0, "run_start"),
        ev(1, "run_end", { status: "completed", resultText: "A-OK" }),
      ],
      [
        ev(0, "run_start"),
        ev(1, "run_end", { status: "completed", resultText: "B-OK" }),
      ],
    ]);
    const report = await runEval(file, "v1", { ...deps, output: () => {} });
    // 若事件串台，第二个 case 会拿到第一个的 resultText 而失败
    expect(report.cases[1].pass).toBe(true);
    expect(report.cases[1].resultText).toBe("B-OK");
  });
});

describe("报告对比读取", () => {
  it("从两个 JSON 报告生成对比", async () => {
    const mkReport = (version: string, pass: boolean) => ({
      version,
      createdAt: "now",
      cases: [{ id: "a", prompt: "x", status: pass ? "completed" : "failed", resultText: "", pass, reason: "", durationMs: 10, inputTokens: 1, outputTokens: 1, toolCalls: 0 }],
      metrics: {
        runs: 1, completed: pass ? 1 : 0, failed: pass ? 0 : 1, aborted: 0,
        successRate: pass ? 1 : 0, totalTurns: 0, totalToolCalls: 0, toolFailureRate: 0,
        toolRejectionRate: 0, totalInputTokens: 1, totalOutputTokens: 1,
        avgDurationMs: 10, totalWarnings: 0, byTool: {}, perRun: [],
      },
      passRate: pass ? 1 : 0,
    });
    const a = path.join(os.tmpdir(), `qa-a-${Date.now()}.json`);
    const b = path.join(os.tmpdir(), `qa-b-${Date.now()}.json`);
    tempFiles.push(a, b);
    await fsPromises.writeFile(a, JSON.stringify(mkReport("v1", true)));
    await fsPromises.writeFile(b, JSON.stringify(mkReport("v2", false)));
    const lines = compareReportsFromFile(a, b);
    expect(lines[0]).toContain("v1 → v2");
    expect(lines.some((l) => l.includes("a: PASS → FAIL"))).toBe(true);
  });
});
