import type { AgentMessage } from "@earendil-works/pi-agent-core";

/**
 * 从会话历史消息中提取文本片段。
 *
 * Pi 消息 content 可能是字符串或内容块数组；只取 text 块，
 * 工具调用与工具结果不展示（避免恢复会话时刷屏）。
 *
 * @param message 单条 Agent 消息。
 * @returns 可读文本；无文本块时返回空字符串。
 */
export function messageText(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: string; text: string } =>
      typeof part === "object" && part !== null &&
      (part as { type?: string }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string")
    .map((part) => part.text)
    .join("\n");
}

/**
 * 把历史消息渲染为终端文本。
 *
 * Flow: AgentMessage[] → 过滤 user/assistant → 提取 text → 带角色前缀的行。
 * 纯函数：不碰 IO，便于确定性测试。
 *
 * @param messages 会话历史。
 * @returns 要输出的行；无可见消息时返回提示。
 */
export function renderHistory(messages: readonly AgentMessage[]): string[] {
  const visible = messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: m.role, text: messageText(m) }))
    .filter((m) => m.text.length > 0);
  if (visible.length === 0) return ["（该会话没有可展示的对话文本）"];
  const lines = ["--- 历史对话 ---"];
  for (const m of visible) {
    const prefix = m.role === "user" ? "> " : "  ";
    // 多段文本用缩进连在一起，保持对话可读性。
    lines.push(`${prefix}${m.text.split("\n").join("\n  ")}`);
  }
  lines.push("--- 历史结束 ---");
  return lines;
}
