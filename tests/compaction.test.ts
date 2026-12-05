import { describe, expect, it, vi } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  compactMessages,
  estimateChars,
  MAX_SUMMARY_INPUT_CHARS,
  placeholderSummary,
  readableText,
  type Summarizer,
} from "../src/features/compaction.js";

/** 构造测试消息；content 用 JSON 长度可控的文本块。 */
function msg(role: string, text: string, type = "text"): AgentMessage {
  return {
    role,
    content: [{ type, text }],
    timestamp: Date.now(),
  } as unknown as AgentMessage;
}

const config = { compactAboveTokens: 100, keepRecentMessages: 2 };

describe("自动压缩摘要", () => {
  it("未超阈值时原样返回，不调用摘要器", async () => {
    const summarizer = vi.fn(async () => "unused");
    const messages = [msg("user", "hi"), msg("assistant", "hello")];
    const { messages: out, result } = await compactMessages(messages, config, summarizer);
    expect(out).toEqual(messages);
    expect(result.compacted).toBe(false);
    expect(summarizer).not.toHaveBeenCalled();
  });

  it("消息数不超过 keep 时不压缩，即使字符超阈值", async () => {
    const summarizer = vi.fn(async () => "unused");
    const messages = [msg("user", "x".repeat(500))];
    const { result } = await compactMessages(messages, config, summarizer);
    expect(result.compacted).toBe(false);
    expect(summarizer).not.toHaveBeenCalled();
  });

  it("超阈值时调用 LLM 摘要并保留最近消息", async () => {
    const summarizer: Summarizer = vi.fn(async (text) => `SUMMARY(${text.length})`);
    const messages = [
      msg("user", "old question that is long enough ".repeat(4)),
      msg("assistant", "old answer that is long enough ".repeat(4)),
      msg("user", "recent 1"),
      msg("assistant", "recent 2"),
    ];
    const { messages: out, result } = await compactMessages(messages, config, summarizer);
    expect(result.compacted).toBe(true);
    expect(result.dropped).toBe(2);
    expect(result.llmGenerated).toBe(true);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({ role: "user" });
    expect(JSON.stringify(out[0])).toContain("SUMMARY(");
    expect(out.slice(1)).toEqual(messages.slice(-2));
    expect(summarizer).toHaveBeenCalledTimes(1);
  });

  it("摘要器抛错时降级为占位摘要，不向循环传播", async () => {
    const summarizer: Summarizer = async () => {
      throw new Error("provider down");
    };
    const messages = [
      msg("user", "x".repeat(120)),
      msg("user", "recent 1"),
      msg("assistant", "recent 2"),
    ];
    const { messages: out, result } = await compactMessages(messages, config, summarizer);
    expect(result.compacted).toBe(true);
    expect(result.llmGenerated).toBe(false);
    expect(result.error).toBe("provider down");
    expect(JSON.stringify(out[0])).toContain("LLM summarization unavailable");
    expect(out.slice(1)).toEqual(messages.slice(-2));
  });

  it("摘要返回空文本时同样降级", async () => {
    const { result } = await compactMessages(
      [msg("user", "x".repeat(120)), msg("user", "r1"), msg("assistant", "r2")],
      config,
      async () => "   ",
    );
    expect(result.llmGenerated).toBe(false);
    expect(result.error).toContain("empty text");
  });

  it("旧消息无可读文本时不调用摘要器", async () => {
    const summarizer = vi.fn(async () => "unused");
    const toolOnly = { role: "toolResult", content: [{ type: "toolCall", id: "x" }] } as unknown as AgentMessage;
    const messages = [toolOnly, msg("user", "recent 1"), msg("assistant", "recent 2")];
    const { result } = await compactMessages(messages, { ...config, compactAboveTokens: 1 }, summarizer);
    expect(result.compacted).toBe(true);
    expect(summarizer).not.toHaveBeenCalled();
    expect(result.llmGenerated).toBe(false);
  });

  it("超长 transcript 被裁剪到上限，保留尾部", async () => {
    const summarizer: Summarizer = vi.fn(async () => "ok");
    const messages = [
      msg("user", "OLD".repeat(3000)),
      msg("user", "recent 1"),
      msg("assistant", "recent 2"),
    ];
    await compactMessages(messages, { compactAboveTokens: 1, keepRecentMessages: 2 }, summarizer);
    const passed = (summarizer as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(passed.length).toBeLessThanOrEqual(MAX_SUMMARY_INPUT_CHARS);
    expect(passed.startsWith("OLD")).toBe(false); // 保留的是尾部
  });

  it("estimateChars 与 readableText 处理非文本块", () => {
    expect(estimateChars([msg("user", "abc")])).toBeGreaterThan(0);
    expect(estimateChars([{ role: "user" } as AgentMessage])).toBe(0);
    expect(readableText(msg("assistant", "hi"))).toBe("assistant: hi");
    expect(readableText({ role: "toolResult", content: [] } as unknown as AgentMessage)).toBe("");
    expect(placeholderSummary(3)).toContain("3 earlier messages");
  });
});
