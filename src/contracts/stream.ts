import type { TaggedError } from "./errors.js";
import type { Message, StopReason, Usage } from "./messages.js";
import type { ToolSchema } from "./tool.js";

/**
 * 循环与任意 LLM 之间唯一的边界。
 *
 * 契约（本项目最重要的一个决定）：
 * StreamFn 对“预期内的失败”永远不抛异常。鉴权失败、限流、provider 不可用、超时，
 * 全部通过携带 `TaggedError` 的 `done` 事件返回。因此循环只有一条失败路径要考虑，
 * 即使适配器写错，也不会因为在迭代器内部抛错而杀死整个 run。
 */
export interface ModelRequest {
  /** 模型标识，通常是 `provider/model` 形式。 */
  model: string;
  /** 系统提示词；每次投影后重新传入，不缓存。 */
  systemPrompt: string;
  /** 本轮要发送的对话历史（已压缩）。 */
  messages: Message[];
  /** 本轮可用的工具 schema。 */
  tools: ToolSchema[];
  /** 输出 token 上限，防止单次回答失控。 */
  maxOutputTokens: number;
  /** 采样温度；未设置时由 provider 默认值决定。 */
  temperature?: number;
}

export type StreamEvent =
  /** 一段增量文本，消费者应立即渲染。 */
  | { type: "text_delta"; text: string }
  /** 一个工具调用开始；`index` 由 provider 给出，用于后续片段归位。 */
  | { type: "tool_call_start"; index: number; id: string; name: string }
  /** 工具参数的 JSON 片段；需要按 `index` 累积后再解析。 */
  | { type: "tool_call_delta"; index: number; argumentsDelta: string }
  /** 用量元数据；允许只提供部分字段。 */
  | { type: "usage"; usage: Partial<Usage> }
  /** 响应结束；预期内的失败通过 `error` 返回，而不是抛异常。 */
  | { type: "done"; stopReason: StopReason; error?: TaggedError };

/**
 * 模型流式适配器的函数签名。
 *
 * @param request 本轮请求：模型、提示词、历史、工具与输出上限。
 * @param signal  取消信号；适配器必须在触发时终止在途请求。
 * @returns 事件异步迭代器，必须以 `done` 结束（成功或失败）。
 */
export type StreamFn = (
  request: ModelRequest,
  signal: AbortSignal,
) => AsyncIterable<StreamEvent>;
