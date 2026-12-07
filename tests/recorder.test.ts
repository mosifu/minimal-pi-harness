import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/contracts/events.js";
import { CostLedger } from "../src/cost/ledger.js";
import { recordUsage } from "../src/cost/recorder.js";

const usageEvent = (at: number): AgentEvent => ({
  type: "usage_reported",
  eventId: "e1", sessionId: "s1", runId: "r1", sequence: 1, at,
  usage: { inputTokens: 1_000_000, outputTokens: 100_000 },
  toolCalls: 0,
  durationMs: 100,
  model: "deepseek-v4.1-flash-1017",
});

describe("费用落盘（REPL 与 TUI 共用）", () => {
  let file: string;
  let ledger: CostLedger;
  beforeEach(() => {
    file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "minipi-recorder-")), "costs.jsonl");
    ledger = new CostLedger(file);
  });
  afterEach(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));

  const context = () => ({
    ledger,
    getSessionId: () => "session-1",
    getModel: () => "deepseek-v4.1-flash-1017",
  });

  it("usage_reported 落盘并返回费用明细", () => {
    const at = Date.UTC(2026, 11, 7, 15, 0); // 东八区 23:00 闲时
    const result = recordUsage(usageEvent(at), context());
    expect(result?.totalCost).toBe(1.4);
    expect(ledger.load()).toHaveLength(1);
    expect(ledger.load()[0]?.sessionId).toBe("session-1");
  });

  it("非 usage 事件不落盘", () => {
    const result = recordUsage({ type: "run_start", eventId: "e0", sessionId: "s1", runId: "r0", sequence: 0, at: 1 }, context());
    expect(result).toBeUndefined();
    expect(ledger.load()).toHaveLength(0);
  });

  it("台账写入失败被吞掉，仍返回费用明细", () => {
    const badLedger = {
      append: () => { throw new Error("disk full"); },
    } as unknown as CostLedger;
    const at = Date.UTC(2026, 11, 7, 15, 0);
    const result = recordUsage(usageEvent(at), { ...context(), ledger: badLedger });
    expect(result?.totalCost).toBe(1.4);
  });
});
