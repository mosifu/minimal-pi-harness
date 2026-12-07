import type { AgentEvent } from "../contracts/events.js";
import type { CostLedger } from "./ledger.js";
import { calculateCost, type CostBreakdown } from "./pricing.js";

/** 费用落盘上下文：由宿主（REPL 或 TUI）提供。 */
export interface RecordContext {
  /** 费用台账。 */
  ledger: CostLedger;
  /** 当前会话 id 读取器。 */
  getSessionId: () => string | undefined;
  /** 当前模型标识读取器。 */
  getModel: () => string;
}

/**
 * 把 usage_reported 事件记为一条费用台账记录。
 *
 * 两个宿主（REPL 与 TUI）共用此函数，避免 TUI 绕过 CLI 的 render()
 * 时费用静默丢失。失败被吞掉——账务问题不中断 Agent 循环。
 *
 * @param event   产品级事件；非 usage_reported 时返回 undefined。
 * @param context 宿主上下文。
 * @returns 费用明细；无可用 usage 时返回 undefined。
 */
export function recordUsage(
  event: AgentEvent,
  context: RecordContext,
): CostBreakdown | undefined {
  if (event.type !== "usage_reported") return undefined;
  const { ledger, getSessionId, getModel } = context;
  const model = getModel();
  const breakdown = calculateCost(
    model,
    {
      inputTokens: event.usage.inputTokens,
      outputTokens: event.usage.outputTokens,
      ...(event.usage.cacheReadTokens !== undefined
        ? { cacheReadTokens: event.usage.cacheReadTokens }
        : {}),
      ...(event.usage.cacheWriteTokens !== undefined
        ? { cacheWriteTokens: event.usage.cacheWriteTokens }
        : {}),
    },
    event.at,
  );
  try {
    ledger.append({
      sessionId: getSessionId() ?? "",
      runId: event.runId,
      at: event.at,
      model,
      cost: breakdown,
    });
  } catch {
    // 台账写入失败不影响 Agent 循环；调用方仍可展示费用行。
  }
  return breakdown;
}
