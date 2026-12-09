import { COMMAND_NAMES } from "./slash.js";

/** 历史导航方向。 */
export type HistoryDirection = "prev" | "next";

/** 补全结果。 */
export interface CompletionResult {
  /** 补全后的输入文本。 */
  text: string;
  /** 若有多个候选，用于提示展示。 */
  candidates: string[];
}

/**
 * 补全斜杠命令：输入 `/co` 这类前缀时补成唯一命令。
 *
 * 只在输入以 `/` 开头且不含空格时补全，避免改动普通任务文本。
 * 多个候选时补全到最长公共前缀，并把候选返回给调用方展示。
 *
 * @param input 当前输入。
 * @returns 补全结果与候选列表。
 */
export function completeCommand(input: string): CompletionResult {
  if (!input.startsWith("/") || input.includes(" ")) {
    return { text: input, candidates: [] };
  }
  const matches = [...COMMAND_NAMES].filter((name) => name.startsWith(input)).sort();
  if (matches.length === 0) return { text: input, candidates: [] };
  if (matches.length === 1) return { text: matches[0]!, candidates: [] };
  return { text: longestCommonPrefix(matches), candidates: matches };
}

/** 求字符串数组的最长公共前缀。 */
function longestCommonPrefix(values: readonly string[]): string {
  if (values.length === 0) return "";
  let prefix = values[0]!;
  for (const value of values.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < value.length && prefix[i] === value[i]) i++;
    prefix = prefix.slice(0, i);
    if (!prefix) break;
  }
  return prefix;
}

/**
 * 在输入历史中导航（上下箭头）。
 *
 * @param history      历史输入，最旧在前。
 * @param cursor       当前位置；-1 表示正在编辑新输入。
 * @param direction    prev 向上、next 向下。
 * @param draft        当前未提交输入，向下越界时恢复。
 * @returns 新的输入文本与游标位置。
 */
export function navigateHistory(
  history: readonly string[],
  cursor: number,
  direction: HistoryDirection,
  draft = "",
): { text: string; cursor: number } {
  if (history.length === 0) return { text: draft, cursor: -1 };
  if (direction === "prev") {
    const next = cursor < 0 ? history.length - 1 : Math.max(0, cursor - 1);
    return { text: history[next]!, cursor: next };
  }
  // next：向下走；越过最新一条时回到草稿。
  if (cursor < 0) return { text: draft, cursor: -1 };
  const next = cursor + 1;
  if (next >= history.length) return { text: draft, cursor: -1 };
  return { text: history[next]!, cursor: next };
}

/**
 * 追加命令到历史，去重且限长。
 *
 * 连续重复命令只保留一条；上限 100 条避免长会话内存增长。
 *
 * @param history 现有历史。
 * @param line    新输入。
 * @returns 新历史数组。
 */
export function pushHistory(history: readonly string[], line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed) return [...history];
  const filtered = history.filter((h) => h !== trimmed);
  return [...filtered, trimmed].slice(-100);
}
