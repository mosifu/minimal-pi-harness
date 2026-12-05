import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message as PiMessage } from "@earendil-works/pi-ai";

/**
 * 自动压缩摘要配置。
 *
 * 每个字段一行说明语义与单位，避免调用方猜测。
 */
export interface CompactionConfig {
  /** 触发压缩的 token 估算阈值；不设则用 60_000。 */
  compactAboveTokens?: number;
  /** 摘要后原样保留的最近消息数；不设则用 12。 */
  keepRecentMessages?: number;
}

/** 摘要器：把旧消息文本交给 LLM，返回摘要字符串。 */
export type Summarizer = (text: string) => Promise<string>;

/** 摘要输入的字符上限；超出时保留尾部，避免超长请求被 provider 拒绝。 */
export const MAX_SUMMARY_INPUT_CHARS = 24_000;

/** 压缩结果：供日志与测试观察，不进入模型上下文。 */
export interface CompactionResult {
  /** 是否实际发生压缩。 */
  compacted: boolean;
  /** 被压缩的旧消息数。 */
  dropped: number;
  /** 摘要是否由 LLM 生成；false 表示降级为占位摘要。 */
  llmGenerated: boolean;
  /** 摘要失败时的原因。 */
  error?: string;
}

/**
 * 估算消息序列的字符数。
 *
 * 设计取舍：用 JSON 长度近似 token，而非真实分词器——
 * 零依赖、确定性、可测试；代价是中文 token 估算偏差较大。
 *
 * @param messages 待估算的消息序列。
 * @returns 字符数（近似 token 数）。
 */
export function estimateChars(messages: readonly AgentMessage[]): number {
  return messages.reduce((sum, message) => {
    const content = (message as { content?: unknown }).content;
    return sum + (content === undefined ? 0 : JSON.stringify(content).length);
  }, 0);
}

/** 从任意消息中取可读文本；toolCall / thinking 等非文本块忽略。 */
export function readableText(message: AgentMessage): string {
  const role = (message as { role?: string }).role ?? "unknown";
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  const parts = content
    .filter((part): part is { type: string; text?: string } =>
      Boolean(part && typeof part === "object" && (part as { type?: string }).type === "text"),
    )
    .map((part) => part.text ?? "");
  // 工具结果消息可能以字符串形式承载内容。
  if (parts.length === 0 && typeof content === "string") return content;
  const body = parts.join("\n");
  return body ? `${role}: ${body}` : "";
}

/** 构造降级摘要：LLM 不可用时的确定性兜底，保证主循环不被阻塞。 */
export function placeholderSummary(dropped: number): string {
  return `[conversation-summary] ${dropped} earlier messages compacted (LLM summarization unavailable). Recent messages preserved verbatim.`;
}

/**
 * 自动压缩：超阈值时把旧消息交给 LLM 摘要，保留最近消息原样。
 *
 * Flow: 估算字符数 → 未超阈值原样返回 → 超阈值切分 → 调摘要器 →
 *       成功用 LLM 摘要 / 失败降级占位 → 返回 [摘要, ...最近消息]。
 *
 * 副作用：调用 summarizer（可能发起真实网络请求）；不修改输入数组。
 * 失败方式：summarizer 抛错时降级，不向 Agent 循环传播。
 *
 * @param messages  当前上下文消息。
 * @param config    阈值与保留条数。
 * @param summarizer LLM 摘要回调。
 * @returns 压缩后的消息数组与压缩结果。
 */
export async function compactMessages(
  messages: readonly AgentMessage[],
  config: CompactionConfig,
  summarizer: Summarizer,
): Promise<{ messages: AgentMessage[]; result: CompactionResult }> {
  const threshold = config.compactAboveTokens ?? 60_000;
  const keep = config.keepRecentMessages ?? 12;
  const result: CompactionResult = { compacted: false, dropped: 0, llmGenerated: false };

  if (messages.length <= keep || estimateChars(messages) < threshold) {
    return { messages: [...messages], result };
  }

  const older = messages.slice(0, -keep);
  const recent = messages.slice(-keep);
  const fullTranscript = older.map(readableText).filter(Boolean).join("\n\n");
  // 尾部优先：越接近当前的上下文越有价值。
  const transcript = fullTranscript.length > MAX_SUMMARY_INPUT_CHARS
    ? fullTranscript.slice(-MAX_SUMMARY_INPUT_CHARS)
    : fullTranscript;
  result.compacted = true;
  result.dropped = older.length;

  if (!transcript.trim()) {
    const summary: PiMessage = {
      role: "user",
      content: placeholderSummary(older.length),
      timestamp: Date.now(),
    };
    return { messages: [summary as AgentMessage, ...recent], result };
  }

  try {
    const text = await summarizer(transcript);
    if (!text || !text.trim()) throw new Error("summarizer returned empty text");
    result.llmGenerated = true;
    const summary: PiMessage = {
      role: "user",
      content: `[conversation-summary] ${older.length} earlier messages:\n${text.trim()}\n\nRecent messages preserved verbatim.`,
      timestamp: Date.now(),
    };
    return { messages: [summary as AgentMessage, ...recent], result };
  } catch (cause) {
    result.error = cause instanceof Error ? cause.message : String(cause);
    const summary: PiMessage = {
      role: "user",
      content: placeholderSummary(older.length),
      timestamp: Date.now(),
    };
    return { messages: [summary as AgentMessage, ...recent], result };
  }
}
