import type { AgentEvent as PiEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { AgentEventBody, RunStatus } from "../contracts/events.js";

/**
 * Pi 事件映射器的可变状态。
 *
 * 把 runtime 中"事件驱动的状态"显式抽出来，使映射逻辑可以脱离 Agent 循环单独测试。
 */
export interface MapperState {
  /** 当前 assistant 消息的已累积文本，用于计算增量。 */
  lastAssistantText: string;
  /** 本次 run 的 token 累计。 */
  inputTokens: number;
  outputTokens: number;
  /** 命中缓存的输入 token；provider 未报告时保持 undefined，不伪装成 0。 */
  cacheReadTokens?: number;
  /** 写入缓存的输入 token；provider 未报告时保持 undefined。 */
  cacheWriteTokens?: number;
  /** 本次 run 的工具调用数。 */
  toolCalls: number;
  /** 模型返回的错误终态原因。 */
  modelError?: string;
  /** 当前运行状态。 */
  status: RunStatus;
}

/** 新建初始映射器状态。 */
export function createMapperState(): MapperState {
  return {
    lastAssistantText: "",
    inputTokens: 0,
    outputTokens: 0,
    toolCalls: 0,
    status: "completed",
  };
}

/**
 * 把一条 Pi 事件映射成零到多条产品级事件，并就地更新状态。
 *
 * Flow: Pi 事件 → 按类型分派 → 产出 AgentEventBody[] → 更新 MapperState。
 * 副作用：修改 state（这是唯一的可变来源，便于测试观察）。
 *
 * 关键规则：
 * - 只有 assistant 消息的文本才发 message_delta，toolResult 的文本永不进入回答。
 * - stopReason=error 只记录原因与失败状态，不伪造空回答。
 * - usage 只累加 assistant 消息自带的 token 数。
 *
 * @param event Pi SDK 事件。
 * @param state 映射器状态（就地更新）。
 * @returns 本次事件产生的产品级事件体。
 */
export function mapPiEvent(event: PiEvent, state: MapperState): AgentEventBody[] {
  switch (event.type) {
    case "turn_start":
      return [{ type: "turn_start", turn: 0 }];

    case "message_start":
      // 新 assistant 消息开始：增量基准归零，否则第 2 轮短文本会被 slice 成空串。
      state.lastAssistantText = "";
      return [];

    case "message_update":
      return deltaEvents(event.message as AgentMessage, state);

    case "message_end": {
      if ((event.message as { role?: string }).role !== "assistant") return [];
      const usage = (event.message as {
        usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
      }).usage;
      if (usage) {
        state.inputTokens += usage.input ?? 0;
        state.outputTokens += usage.output ?? 0;
        // SDK 的 input 是输入总量；cacheRead/cacheWrite 是其中的子集。
        // 未报告的 provider 保持 undefined，费用模块据此判断是否启用分档计价。
        if (typeof usage.cacheRead === "number") {
          state.cacheReadTokens = (state.cacheReadTokens ?? 0) + usage.cacheRead;
        }
        if (typeof usage.cacheWrite === "number") {
          state.cacheWriteTokens = (state.cacheWriteTokens ?? 0) + usage.cacheWrite;
        }
      }
      const failure = modelFailure(event.message);
      if (failure) {
        state.modelError = failure;
        state.status = "failed";
      }
      const bodies = deltaEvents(event.message as AgentMessage, state);
      bodies.push({ type: "message_end", turn: 0, message: event.message as never });
      return bodies;
    }

    case "tool_execution_start":
      return [{
        type: "tool_start",
        turn: 0,
        toolCallId: event.toolCallId,
        name: event.toolName,
        args: (event.args ?? {}) as Record<string, unknown>,
      }];

    case "tool_execution_end": {
      state.toolCalls += 1;
      const content = Array.isArray(event.result?.content)
        ? event.result.content.map((part: { type?: string; text?: string }) =>
            part?.type === "text" ? part.text ?? "" : "",
          ).join("\n")
        : String(event.result?.content ?? "");
      return [{
        type: "tool_end",
        turn: 0,
        toolCallId: event.toolCallId,
        name: event.toolName,
        result: { content: content || "(no output)", isError: event.isError },
        durationMs: 0,
      }];
    }

    case "turn_end":
      return [{ type: "turn_end", turn: 0 }];

    default:
      return [];
  }
}

/** 从累积文本中算出增量事件；非前缀时整段发出。 */
function deltaEvents(message: AgentMessage, state: MapperState): AgentEventBody[] {
  const text = messageText(message);
  if (!text || text === state.lastAssistantText) return [];
  const delta = textDelta(state.lastAssistantText, text);
  if (delta.length === 0) return [];
  state.lastAssistantText = text;
  return [{ type: "message_delta", turn: 0, delta }];
}

/** 从 assistant 消息中提取错误终态的原因。 */
export function modelFailure(message: AgentMessage): string | undefined {
  if ((message as { stopReason?: string }).stopReason !== "error") return undefined;
  const detail = (message as { errorMessage?: string }).errorMessage;
  return detail && detail.length > 0 ? detail : "provider error";
}

/** 从累积文本中算出本次增量。 */
export function textDelta(previous: string, current: string): string {
  if (!current || current === previous) return "";
  return current.startsWith(previous) ? current.slice(previous.length) : current;
}

/** 从 AgentMessage 中取出全部文本片段；非文本块（thinking / toolCall）忽略。 */
export function messageText(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: string; text: string } =>
      Boolean(part && typeof part === "object" && (part as { type?: string }).type === "text"),
    )
    .map((part) => part.text)
    .join("");
}
