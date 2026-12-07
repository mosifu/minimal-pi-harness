import type { TaggedError } from "./errors.js";

/**
 * 对话记录的数据模型。
 *
 * 这里永远不出现 provider 的原始载荷。适配器负责把这些消息翻译成各家 API
 * 需要的线上格式，因此循环和所有策略钩子都与 provider 无关。
 */
export type StopReason =
  /** 模型正常结束。 */
  | "stop"
  /** 模型要求调用工具。 */
  | "tool_use"
  /** 输出 token 上限截断，工具参数可能不完整。 */
  | "length"
  /** 适配器报告错误。 */
  | "error"
  /** 调用方中断。 */
  | "aborted";

export interface Usage {
  /** 提示词侧 token 数，含历史、系统提示词与工具结果。 */
  inputTokens: number;
  /** 生成侧 token 数。 */
  outputTokens: number;
  /** 命中缓存的输入 token 数；provider 不支持时省略，不填 0（避免把"未知"伪装成"没有"）。 */
  cacheReadTokens?: number;
  /** 写入缓存的输入 token 数；仅部分 provider 报告。 */
  cacheWriteTokens?: number;
}

export interface TextPart {
  /** 判别式，固定为 text。 */
  type: "text";
  /** 文本内容，按到达顺序拼接。 */
  text: string;
}

export interface ImagePart {
  /** 判别式，固定为 image。 */
  type: "image";
  /** 图片的 MIME 类型，如 image/png。 */
  mimeType: string;
  /** Base64 编码的图片数据。 */
  data: string;
}

export interface ToolCallPart {
  /** 判别式，固定为 toolCall。 */
  type: "toolCall";
  /** 调用 id，用于把结果与请求配对。 */
  id: string;
  /** 工具名，必须存在于本轮的工具菜单中。 */
  name: string;
  /** 已解析的参数对象；解析失败由循环另行记录。 */
  arguments: Record<string, unknown>;
}

export interface ToolResultPart {
  /** 判别式，固定为 toolResult。 */
  type: "toolResult";
  /** 对应的调用 id，保证 assistant/tool 严格配对。 */
  toolCallId: string;
  /** 被调用工具的名字，便于日志阅读。 */
  name: string;
  /** 回传给模型的文本。 */
  content: string;
  /** 工具是否失败；非零退出码不算失败。 */
  isError?: boolean;
}

export interface UserMessage {
  /** 判别式，固定为 user。 */
  role: "user";
  /** 用户输入的文本或图片片段。 */
  content: Array<TextPart | ImagePart>;
  /** 写入时刻（epoch 毫秒），用于排序与 trace。 */
  at: number;
}

export interface AssistantMessage {
  /** 判别式，固定为 assistant。 */
  role: "assistant";
  /** 模型输出：文本与/或工具调用，按生成顺序排列。 */
  content: Array<TextPart | ToolCallPart>;
  /** 本次响应为什么结束；决定循环是否继续。 */
  stopReason: StopReason;
  /** 本次响应的 token 用量（若适配器提供）。 */
  usage?: Usage;
  /** 失败详情；仅当 stopReason 为 error 时存在。 */
  error?: TaggedError;
  /** 写入时刻（epoch 毫秒）。 */
  at: number;
}

/** 一次工具调用对应一条消息，保证 assistant / tool 的配对没有歧义。 */
export interface ToolMessage {
  /** 判别式，固定为 tool。 */
  role: "tool";
  /** 单条工具结果。 */
  content: ToolResultPart;
  /** 写入时刻（epoch 毫秒）。 */
  at: number;
}

/** 对话记录的三种消息：用户输入、模型输出、工具结果。 */
export type Message = UserMessage | AssistantMessage | ToolMessage;

/**
 * 构造一条只含单个文本片段的用户消息。
 *
 * @param text 用户输入；由调用方负责组装，这里不做裁剪。
 * @param at   毫秒时间戳；可注入，便于测试产出稳定转录。
 * @returns 可直接追加到对话记录的 `UserMessage`。
 */
export function userMessage(text: string, at: number = Date.now()): UserMessage {
  return { role: "user", content: [{ type: "text", text }], at };
}

/**
 * 提取任意消息中的可读文本，忽略工具调用。
 *
 * @param message 任意一条对话记录。
 * @returns 按片段顺序拼接的 assistant / user 文本；工具消息直接返回其结果内容。
 *          不会抛错，可能为空字符串。
 */
export function textOf(message: Message): string {
  if (message.role === "tool") return message.content.content;
  return message.content
    .filter((part): part is TextPart => part.type === "text")
    .map((part) => part.text)
    .join("");
}

/**
 * 列出 assistant 消息请求的工具调用。
 *
 * @param message 任意一条对话记录；非 assistant 消息返回空数组。
 * @returns 按输出顺序排列的工具调用片段。循环用它判断本轮该继续还是终止。
 */
export function toolCallsOf(message: Message): ToolCallPart[] {
  if (message.role !== "assistant") return [];
  return message.content.filter((part): part is ToolCallPart => part.type === "toolCall");
}

/**
 * 估算一条消息的字符数。
 *
 * Flow: 消息各片段 → 累加字符数 → 上下文字节层再除以 4 近似 token。
 * 工具调用参数按其 JSON 编码计数，因为 provider 重新序列化时大致就是这个体积。
 *
 * @param message 单条对话记录。
 * @returns 字符数；空片段或非文本片段计 0。
 */
export function messageChars(message: Message): number {
  if (message.role === "tool") return message.content.content.length;
  let total = 0;
  for (const part of message.content) {
    if (part.type === "text") total += part.text.length;
    else if (part.type === "toolCall") total += JSON.stringify(part.arguments).length + part.name.length;
    else total += 0;
  }
  return total;
}
