import fs from "node:fs";
import path from "node:path";
import type { CostBreakdown } from "./pricing.js";
import { appendJsonLine } from "../jsonl.js";

/** 一条费用记录，与 usage_reported 事件一一对应。 */
export interface CostRecord {
  /** 所属会话 id。 */
  sessionId: string;
  /** 所属 run id。 */
  runId: string;
  /** 请求时刻（epoch 毫秒）。 */
  at: number;
  /** 模型标识。 */
  model: string;
  /** 费用明细。 */
  cost: CostBreakdown;
}

/** 累计汇总。 */
export interface CostSummary {
  /** 记录条数。 */
  runs: number;
  /** 输入总量。 */
  inputTokens: number;
  /** 输出总量。 */
  outputTokens: number;
  /** 缓存命中总量。 */
  cacheReadTokens: number;
  /** 缓存写入总量。 */
  cacheWriteTokens: number;
  /** 累计费用（元）。 */
  totalCost: number;
  /** 未定价的 run 数。 */
  unpricedRuns: number;
  /**
   * 旧口径记录数（缺 cost.inputTokens 字段）。
   *
   * FIX-018 之前的记录按 `input - cacheRead` 计费，金额不可信。
   * 汇总时单独计数，让 UI 明确警示，不静默给出误导性总额。
   */
  legacyRuns: number;
}

/**
 * 费用台账：append-only JSONL。
 *
 * Flow: record → JSON.stringify → appendFileSync → load 时逐行解析跳过坏行。
 * 副作用：写文件系统；写入失败向下抛出，由调用方决定是否吞掉。
 */
export class CostLedger {
  constructor(private readonly file: string) {}

  /** 追加一条记录。 */
  append(record: CostRecord): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    appendJsonLine(this.file, record);
  }

  /** 读取全部记录；坏行跳过，容忍进程硬杀造成的半行。 */
  load(): CostRecord[] {
    if (!fs.existsSync(this.file)) return [];
    return fs.readFileSync(this.file, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as CostRecord];
        } catch {
          return [];
        }
      });
  }

  /** 按会话过滤并汇总。 */
  summary(sessionId?: string): CostSummary {
    const records = this.load().filter((r) => !sessionId || r.sessionId === sessionId);
    const sum = (get: (r: CostRecord) => number) =>
      Math.round(records.reduce((acc, r) => acc + get(r), 0) * 1e6) / 1e6;
    return {
      runs: records.length,
      // 直接累加 provider 报告的 input；cacheRead/cacheWrite 是并列项，不能并入。
      inputTokens: sum((r) => r.cost.inputTokens),
      outputTokens: sum((r) => r.cost.outputTokens),
      cacheReadTokens: sum((r) => r.cost.cacheReadTokens),
      cacheWriteTokens: sum((r) => r.cost.cacheWriteTokens),
      totalCost: sum((r) => r.cost.totalCost),
      unpricedRuns: records.filter((r) => r.cost.unpriced).length,
      legacyRuns: records.filter((r) => typeof r.cost.inputTokens !== "number").length,
    };
  }

  /** 最近 N 条记录， newest first。 */
  recent(limit = 10): CostRecord[] {
    return this.load().reverse().slice(0, limit);
  }
}
