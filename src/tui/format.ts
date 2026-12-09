import type { DisplayLine } from "./App.js";

/** 一行 Claude Code 风格的展示结果。 */
export interface FormattedLine {
  /** 行首标记（如 `>`、`●`）；空串表示无标记。 */
  marker: string;
  /** 标记颜色。 */
  markerColor?: "green" | "cyan" | "yellow" | "red" | "gray";
  /** 正文。 */
  text: string;
  /** 正文是否加粗；工具调用常用。 */
  bold?: boolean;
  /** 正文颜色。 */
  textColor?: "green" | "cyan" | "yellow" | "red" | "gray";
}

/**
 * 判断是否是不该占据终端空间的内部噪声行。
 *
 * Claude Code 不显示 `completed` 这类终态标记；它属于事件层，
 * 用户关心的是回答本身。
 *
 * @param line 内部展示行。
 * @returns true 表示该行应隐藏。
 */
export function isNoiseLine(line: DisplayLine): boolean {
  return line.speaker === "system" && /^\[(completed|failed|aborted)\]$/.test(line.text);
}

/**
 * 把内部展示行映射成 Claude Code 风格。
 *
 * 设计原则：去掉冗长角色标签。用户输入用 `>`，工具调用用 `●`，
 * 模型回答直接显示正文——与 Claude Code 的终端观感一致。
 *
 * @param line 内部展示行。
 * @returns 风格化后的行。
 */
export function formatLine(line: DisplayLine): FormattedLine {
  switch (line.speaker) {
    case "you":
      return { marker: "> ", markerColor: "green", text: line.text };
    case "assistant":
      return { marker: "", text: line.text };
    case "tool": {
      // 工具开始行形如 `$ name {args}`，转成 `● name(args)`。
      const match = /^\$\s+(\S+)\s+(\{.*\})$/.exec(line.text);
      if (match) {
        return { marker: "● ", markerColor: "cyan", text: `${match[1]}(${compactArgs(match[2]!)})`, bold: true };
      }
      // 工具结果行保留 ✓/✗，去掉多余前缀。
      return {
        marker: "  └ ",
        markerColor: line.isError ? "red" : "gray",
        text: line.text,
        textColor: line.isError ? "red" : undefined,
      };
    }
    case "gate":
      return { marker: "  ⚿ ", markerColor: line.isError ? "red" : "yellow", text: line.text };
    case "notice":
      return { marker: "  · ", markerColor: line.isError ? "red" : "gray", text: line.text };
    case "system":
      // [completed] 这类终态行压成暗灰，不打断阅读。
      return { marker: "", text: line.text, textColor: "gray" };
    default:
      return { marker: "", text: line.text };
  }
}

/** 压缩 JSON 参数：去掉外层花括号与引号，让工具行保持单行紧凑。 */
export function compactArgs(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.entries(parsed)
      .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`.replace(/\)$/, ""))
      .join(", ");
  } catch {
    return raw.slice(0, 80);
  }
}

/**
 * 生成底部状态栏（单行，无边框）。
 *
 * 格式：`model · mode · ctx [████░░] 42% · ¥0.001234`
 *
 * @param model    模型标签。
 * @param mode     权限模式。
 * @param usedPct  上下文占用百分比（0-100）。
 * @param feeText  费用文本。
 * @returns 单行状态文本。
 */
export function formatStatusBar(model: string, mode: string, usedPct: number, feeText: string): string {
  const pct = Math.max(0, Math.min(100, Math.round(usedPct)));
  // 有用量但不足一格时至少显示一格，避免新手误以为统计失效。
  const filled = usedPct > 0 ? Math.max(1, Math.round((pct / 100) * 10)) : 0;
  const bar = `${"█".repeat(filled)}${"░".repeat(10 - filled)}`;
  const pctText = usedPct > 0 && pct === 0 ? "<1%" : `${pct}%`;
  return `${model} · ${mode} · ctx [${bar}] ${pctText} · ${feeText}`;
}
