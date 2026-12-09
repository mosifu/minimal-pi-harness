import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CostLedger, type CostRecord } from "../src/cost/ledger.js";

const record = (sessionId: string, cost: number, unpriced = false): CostRecord => ({
  sessionId,
  runId: `run-${sessionId}-${cost}`,
  at: Date.now(),
  model: "deepseek-v4.1-flash-1017",
  cost: {
    inputTokens: 1000,
    billableInputTokens: 1000,
    outputTokens: 100,
    cacheReadTokens: 10,
    cacheWriteTokens: 0,
    tier: "idle",
    price: { input: 1, output: 4, cacheRead: 0.02 },
    inputCost: 0.001,
    outputCost: 0.0004,
    cacheReadCost: 0.0000002,
    cacheWriteCost: 0,
    totalCost: cost,
    unpriced,
  },
});

describe("费用台账", () => {
  let file: string;
  beforeEach(() => {
    file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "minipi-cost-")), "costs.jsonl");
  });
  afterEach(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));

  it("追加并读取记录", () => {
    const ledger = new CostLedger(file);
    ledger.append(record("s1", 0.5));
    ledger.append(record("s2", 1.25));
    expect(ledger.load()).toHaveLength(2);
    expect(ledger.load()[0]?.cost.totalCost).toBe(0.5);
  });

  it("summary 按会话过滤", () => {
    const ledger = new CostLedger(file);
    ledger.append(record("s1", 0.5));
    ledger.append(record("s2", 1.25));
    expect(ledger.summary("s1").runs).toBe(1);
    expect(ledger.summary("s1").totalCost).toBe(0.5);
    expect(ledger.summary().totalCost).toBe(1.75);
  });

  it("summary 汇总 token 与未定价 run 数", () => {
    const ledger = new CostLedger(file);
    ledger.append(record("s1", 0.5));
    ledger.append(record("s1", 0, true));
    const s = ledger.summary("s1");
    expect(s.runs).toBe(2);
    // BUG-R5-001：summary 累加原始 input，cacheRead 是并列项不并入。
    expect(s.inputTokens).toBe(2000);
    expect(s.outputTokens).toBe(200);
    expect(s.unpricedRuns).toBe(1);
  });

  it("FIX-018 防御：缺 inputTokens 的旧口径记录被标为 legacy", () => {
    const ledger = new CostLedger(file);
    ledger.append(record("s1", 0.5));
    // 模拟 FIX-018 之前的记录：cost 无 inputTokens 字段
    const legacy = record("s1", 0.3);
    const { inputTokens: _drop, ...oldCost } = legacy.cost;
    ledger.append({ ...legacy, cost: oldCost as typeof legacy.cost });
    const s = ledger.summary("s1");
    expect(s.runs).toBe(2);
    expect(s.legacyRuns).toBe(1);
  });

  it("recent 返回最新记录优先", () => {
    const ledger = new CostLedger(file);
    ledger.append(record("s1", 0.1));
    ledger.append(record("s1", 0.2));
    expect(ledger.recent(1)[0]?.cost.totalCost).toBe(0.2);
  });

  it("硬杀半行后追加的新记录仍完整可读（FIX-019）", () => {
    const ledger = new CostLedger(file);
    ledger.append(record("s1", 0.5));
    fs.appendFileSync(file, '{"sessionId":"s1","at":', "utf8");
    ledger.append(record("s2", 0.7));
    const rows = ledger.load();
    expect(rows.map((r) => r.sessionId)).toEqual(["s1", "s2"]);
  });

  it("容忍坏行，不因半行崩溃", () => {
    const ledger = new CostLedger(file);
    ledger.append(record("s1", 0.5));
    fs.appendFileSync(file, '{"broken":\n', "utf8");
    expect(ledger.load()).toHaveLength(1);
  });

  it("无文件时返回空", () => {
    const ledger = new CostLedger(path.join(path.dirname(file), "missing.jsonl"));
    expect(ledger.load()).toEqual([]);
    expect(ledger.summary().runs).toBe(0);
  });
});
