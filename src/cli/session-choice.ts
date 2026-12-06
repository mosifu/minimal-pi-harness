import readline from "node:readline";
import type { SessionSummary } from "../session/storage.js";

/**
 * 渲染会话候选列表。
 *
 * title 通常是首条用户消息，作为可辨识标签；无标题时回退到 id 与消息数。
 * 纯函数：不碰 IO，便于确定性测试。
 *
 * @param sessions 候选会话（按修改时间倒序）。
 * @returns 要输出的行。
 */
export function renderSessionChoices(sessions: readonly SessionSummary[]): string[] {
  const lines = ["当前目录有多个会话，选择要接续的："];
  sessions.forEach((s, index) => {
    const title = s.title && s.title !== "???" ? s.title : "(无标题)";
    const time = s.modifiedAt.slice(0, 16).replace("T", " ");
    lines.push(`  ${index + 1}. ${title}  [${time}, ${s.messageCount} msgs]`);
  });
  lines.push("输入序号后回车；直接回车选第 1 个。");
  return lines;
}

/**
 * 解析用户选择的序号。
 *
 * 规则：空输入选第 1 个；数字在范围内选对应项；其他返回 undefined（重新选择）。
 *
 * @param input     用户输入。
 * @param count     候选数。
 * @returns 0-based 索引；输入无效时返回 undefined。
 */
export function parseSessionChoice(input: string, count: number): number | undefined {
  const trimmed = input.trim();
  if (trimmed === "") return count > 0 ? 0 : undefined;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const index = Number(trimmed) - 1;
  return index >= 0 && index < count ? index : undefined;
}

/**
 * 一次性读取一行，读完即关闭 readline。
 *
 * 用于启动阶段选择会话，必须在 REPL 创建自己的 readline 之前调用，
 * 避免两个接口争抢 stdin。
 *
 * 提示文本由调用方先输出，本函数只负责读取一行。
 *
 * @returns 用户输入；输入流关闭时返回 null。
 */
export async function readOneLine(): Promise<string | null> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY),
  });
  try {
    return await new Promise<string | null>((resolve) => {
      rl.once("line", (line) => resolve(line));
      rl.once("close", () => resolve(null));
    });
  } finally {
    rl.close();
  }
}
