import fs from "node:fs";
import type { AggregateMetrics } from "./metrics.js";

/** 数据集中的一个评测用例。 */
export interface EvalCase {
  /** 稳定 id，用于跨版本对比。 */
  id: string;
  /** 发送给 Agent 的任务文本。 */
  prompt: string;
  /**
   * 预期结果文本；结果中包含它即判 pass。
   * 不填时只检查 run 是否正常完成（status=completed）。
   */
  expectText?: string;
  /** 用例说明，写进报告便于回看。 */
  description?: string;
}

/** 单个用例的执行结果。 */
export interface CaseResult {
  id: string;
  prompt: string;
  status: string;
  resultText: string;
  pass: boolean;
  /** 判定理由。 */
  reason: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  toolCalls: number;
}

/** 一次数据集运行的报告。 */
export interface EvalReport {
  /** 版本标签，由调用方注入（如 commit hash 或 prompt 版本）。 */
  version: string;
  createdAt: string;
  cases: CaseResult[];
  metrics: AggregateMetrics;
  /** pass 数 / 总用例数。 */
  passRate: number;
}

/** Runner 依赖：只要求一个能跑单条 prompt 的函数。 */
export interface RunnerDeps {
  version: string;
  run: (prompt: string) => Promise<{
    status: string;
    resultText: string;
    durationMs: number;
    inputTokens: number;
    outputTokens: number;
    toolCalls: number;
  }>;
}

/**
 * 判定单个用例是否通过。
 *
 * 规则：先判 run 终态；再判 expectText 是否出现在结果中。
 * 纯函数——判定逻辑可独立测试，不依赖模型或 IO。
 *
 * @param testCase 用例定义。
 * @param result   实际执行结果。
 * @returns 是否通过及理由。
 */
export function judgeCase(
  testCase: EvalCase,
  result: { status: string; resultText: string },
): { pass: boolean; reason: string } {
  if (result.status !== "completed") {
    return { pass: false, reason: `run status=${result.status}` };
  }
  if (testCase.expectText) {
    if (!result.resultText.includes(testCase.expectText)) {
      return { pass: false, reason: `expected text not found: ${testCase.expectText}` };
    }
    return { pass: true, reason: "status=completed and expected text found" };
  }
  return { pass: true, reason: "status=completed" };
}

/**
 * 运行一个数据集。
 *
 * Flow: 读 JSONL → 逐条 run → judge → 汇总报告。
 * 副作用：调用注入的 run；本函数不写文件。
 *
 * @param cases 用例列表。
 * @param deps  注入的版本标签与执行函数。
 * @returns 评估报告。
 */
export async function runDataset(cases: readonly EvalCase[], deps: RunnerDeps): Promise<EvalReport> {
  const results: CaseResult[] = [];
  for (const testCase of cases) {
    const actual = await deps.run(testCase.prompt);
    const verdict = judgeCase(testCase, actual);
    results.push({
      id: testCase.id,
      prompt: testCase.prompt,
      status: actual.status,
      resultText: actual.resultText,
      ...verdict,
      durationMs: actual.durationMs,
      inputTokens: actual.inputTokens,
      outputTokens: actual.outputTokens,
      toolCalls: actual.toolCalls,
    });
  }
  return {
    version: deps.version,
    createdAt: new Date().toISOString(),
    cases: results,
    metrics: aggregateFromCases(results),
    passRate: results.length === 0 ? 0 : results.filter((r) => r.pass).length / results.length,
  };
}

/** 从用例结果反推聚合指标（报告自包含，不依赖原始事件日志）。 */
function aggregateFromCases(results: readonly CaseResult[]): AggregateMetrics {
  const total = (fn: (r: CaseResult) => number) => results.reduce((acc, r) => acc + fn(r), 0);
  const completed = results.filter((r) => r.status === "completed").length;
  return {
    runs: results.length,
    completed,
    failed: results.filter((r) => r.status === "failed").length,
    aborted: results.filter((r) => r.status === "aborted").length,
    successRate: results.length === 0 ? 0 : completed / results.length,
    totalTurns: 0, // 用例结果不记录轮次，如实填 0
    totalToolCalls: total((r) => r.toolCalls),
    toolFailureRate: 0, // 用例层无工具成功/失败拆分，如实填 0
    toolRejectionRate: 0,
    totalInputTokens: total((r) => r.inputTokens),
    totalOutputTokens: total((r) => r.outputTokens),
    avgDurationMs: results.length === 0 ? 0 : total((r) => r.durationMs) / results.length,
    totalWarnings: 0,
    byTool: {},
    perRun: [],
  };
}

/**
 * 读取 JSONL 数据集；跳过坏行，校验必填字段。
 *
 * @param filePath 数据集路径。
 * @returns 用例列表。
 */
export function loadDataset(filePath: string): EvalCase[] {
  const raw = fs.readFileSync(filePath, "utf8");
  const cases: EvalCase[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as EvalCase;
      if (typeof parsed.id !== "string" || typeof parsed.prompt !== "string") continue;
      cases.push(parsed);
    } catch {
      continue; // 坏行跳过，不让整个数据集失效
    }
  }
  return cases;
}

/**
 * 比较两个版本的评估报告。
 *
 * @param before 基线报告。
 * @param after  新版本报告。
 * @returns 可读的对比行；用例级变化逐条列出。
 */
export function compareReports(before: EvalReport, after: EvalReport): string[] {
  const lines = [
    `version: ${before.version} → ${after.version}`,
    `pass rate: ${(before.passRate * 100).toFixed(1)}% → ${(after.passRate * 100).toFixed(1)}%`,
    `avg duration: ${Math.round(before.metrics.avgDurationMs)}ms → ${Math.round(after.metrics.avgDurationMs)}ms`,
    `tokens in/out: ${before.metrics.totalInputTokens}/${before.metrics.totalOutputTokens} → ${after.metrics.totalInputTokens}/${after.metrics.totalOutputTokens}`,
  ];
  const afterById = new Map(after.cases.map((c) => [c.id, c]));
  for (const c of before.cases) {
    const other = afterById.get(c.id);
    if (!other) {
      lines.push(`${c.id}: missing in after`);
      continue;
    }
    if (c.pass !== other.pass) {
      lines.push(`${c.id}: ${c.pass ? "PASS" : "FAIL"} → ${other.pass ? "PASS" : "FAIL"}`);
    }
  }
  return lines;
}
