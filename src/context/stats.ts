import type { AgentEvent } from "../contracts/events.js";

/** 上下文统计快照。 */
export interface ContextSnapshot {
  /** 当前消息数。 */
  messageCount: number;
  /** 本次会话累计输入 token（来自真实 usage_reported）。 */
  inputTokens: number;
  /** 本次会话累计输出 token。 */
  outputTokens: number;
  /** 缓存命中 token。 */
  cacheReadTokens: number;
  /** 缓存写入 token。 */
  cacheWriteTokens: number;
  /** 自动压缩阈值；未设置时用运行时默认值 60_000。 */
  compactAboveTokens: number;
  /** 已发现技能数。 */
  skillCount: number;
  /** 已连接 MCP 服务器数。 */
  mcpServerCount: number;
  /** 当前工具数。 */
  toolCount: number;
}

/** 默认压缩阈值，与 runtime 保持一致。 */
export const DEFAULT_COMPACT_THRESHOLD = 60_000;

/**
 * 从事件流累计真实 token 用量。
 *
 * 刻意不用字符数估算：估算值不可验证，且会在面试追问时暴露为编造数据。
 * 只有 provider 真正报告 usage 才有数字，否则如实为 0。
 *
 * @param events 当前会话事件。
 * @returns token 累计值。
 */
export function accumulateUsage(events: readonly AgentEvent[]): {
  input: number; output: number; cacheRead: number; cacheWrite: number;
} {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  for (const event of events) {
    if (event.type !== "usage_reported") continue;
    input += event.usage.inputTokens;
    output += event.usage.outputTokens;
    cacheRead += event.usage.cacheReadTokens ?? 0;
    cacheWrite += event.usage.cacheWriteTokens ?? 0;
  }
  return { input, output, cacheRead, cacheWrite };
}

/**
 * 生成 /context 可读报告。
 *
 * 展示"占用多少 + 距离压缩还有多远"，让新手理解上下文是会耗尽的资源。
 *
 * @param snapshot 上下文统计。
 * @returns 多行报告。
 */
export function renderContext(snapshot: ContextSnapshot): string[] {
  const used = snapshot.inputTokens + snapshot.outputTokens;
  const rawPct = snapshot.compactAboveTokens > 0
    ? Math.min(100, (used / snapshot.compactAboveTokens) * 100)
    : 0;
  const pct = Math.round(rawPct);
  const remaining = Math.max(0, snapshot.compactAboveTokens - used);
  const barLen = 24;
  // 有用量但不足一格时至少显示一格；否则新手会误以为统计失败。
  const filled = used > 0 ? Math.max(1, Math.round((rawPct / 100) * barLen)) : 0;
  const bar = `${"█".repeat(filled)}${"░".repeat(barLen - filled)}`;
  const pctText = used > 0 && rawPct < 1 ? "<1%" : `${pct}%`;
  return [
    `=== 上下文 (当前会话) ===`,
    `消息数            ${snapshot.messageCount}`,
    `工具数            ${snapshot.toolCount}`,
    `Skills            ${snapshot.skillCount}`,
    `MCP 服务器        ${snapshot.mcpServerCount}`,
    "",
    `输入 token        ${snapshot.inputTokens.toLocaleString("zh-CN")}`,
    `输出 token        ${snapshot.outputTokens.toLocaleString("zh-CN")}`,
    `缓存命中          ${snapshot.cacheReadTokens.toLocaleString("zh-CN")}`,
    `缓存写入          ${snapshot.cacheWriteTokens.toLocaleString("zh-CN")}`,
    "",
    `压缩阈值          ${snapshot.compactAboveTokens.toLocaleString("zh-CN")} token`,
    `距压缩约          ${remaining.toLocaleString("zh-CN")} token`,
    `占用              ${bar} ${pctText}`,
    "",
    "说明：token 来自模型实际返回的 usage，不是字符数估算；",
    "      达到阈值时会自动压缩旧消息，可用 /compact 手动触发。",
  ];
}
