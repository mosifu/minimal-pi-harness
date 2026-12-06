import fs from "node:fs";
import type { AgentEvent } from "../contracts/events.js";
import type { TinyCodeRuntime } from "../pi/runtime.js";
import type { SessionManager } from "../session/manager.js";
import {
  compareReports,
  loadDataset,
  runDataset,
  type EvalReport,
} from "../evaluation/dataset.js";

/** 从一次 run 的事件里提取评估所需的结果。 */
export function outcomeFromEvents(events: readonly AgentEvent[]) {
  const end = [...events].reverse().find((e) => e.type === "run_end");
  const usage = events.find((e) => e.type === "usage_reported");
  return {
    status: end?.type === "run_end" ? end.status : "running",
    resultText: end?.type === "run_end" ? end.resultText : "",
    durationMs: usage?.type === "usage_reported" ? usage.durationMs : 0,
    inputTokens: usage?.type === "usage_reported" ? usage.usage.inputTokens : 0,
    outputTokens: usage?.type === "usage_reported" ? usage.usage.outputTokens : 0,
    toolCalls: usage?.type === "usage_reported" ? usage.toolCalls : 0,
  };
}

/** 评估命令依赖。 */
export interface EvalDeps {
  runtime: TinyCodeRuntime;
  session: SessionManager;
  /** 输出报告的函数。 */
  output: (line: string) => void;
}

/**
 * 运行数据集评估。
 *
 * 每个 case 前 reset Agent，保证上下文隔离；事件统一落到当前会话，
 * 用 runId 区分。评估结束后不落盘报告文件，由调用方决定。
 *
 * @param datasetPath 数据集 JSONL 路径。
 * @param version     版本标签。
 * @param deps        运行依赖。
 * @returns 评估报告。
 */
export async function runEval(datasetPath: string, version: string, deps: EvalDeps): Promise<EvalReport> {
  const cases = loadDataset(datasetPath);
  let before = deps.session.readEvents().length;
  return runDataset(cases, {
    version,
    run: async (prompt) => {
      deps.runtime.agent.reset();
      await deps.runtime.prompt(prompt);
      // 只看本次 run 新增的事件；基线随每个 case 推进。
      const all = deps.session.readEvents();
      const events = all.slice(before);
      before = all.length;
      const runStart = events.findLastIndex((e) => e.type === "run_start");
      const lastEnd = events.findLastIndex((e) => e.type === "run_end");
      return outcomeFromEvents(runStart >= 0 && lastEnd >= runStart ? events.slice(runStart, lastEnd + 1) : []);
    },
  });
}

/** 读取两份报告并输出对比。 */
export function compareReportsFromFile(aPath: string, bPath: string): string[] {
  const a = JSON.parse(fs.readFileSync(aPath, "utf8")) as EvalReport;
  const b = JSON.parse(fs.readFileSync(bPath, "utf8")) as EvalReport;
  return compareReports(a, b);
}
