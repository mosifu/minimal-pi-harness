export interface DiffSummary {
  /** 统一 diff 风格的预览文本。 */
  text: string;
  /** 新增行数。 */
  added: number;
  /** 删除行数。 */
  removed: number;
  /** 是否因 `maxLines` 或文件过大而没能给出完整 diff。 */
  truncated: boolean;
}

/**
 * 按行切分文本；末尾换行会产生一个空元素，这里去掉它，
 * 让行号与编辑器里看到的保持一致。
 *
 * @returns 每行一个元素；空字符串输入返回空数组。
 */
export function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * 统计两个版本之间新增与删除的行数。
 *
 * @returns 常规大小的文件返回行级 diff 的精确计数；超大文件退化为
 *          “公共前后缀裁剪”的近似值——那种规模下精确 LCS 的代价远超收益。
 */
export function summarizeLineChange(
  oldText: string,
  newText: string,
): { added: number; removed: number } {
  const before = splitLines(oldText);
  const after = splitLines(newText);

  if (before.length * after.length <= 4_000_000) {
    const ops = lcsOps(before, after);
    return {
      added: ops.filter((op) => op.kind === "+").length,
      removed: ops.filter((op) => op.kind === "-").length,
    };
  }

  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    removed: before.length - prefix - suffix,
    added: after.length - prefix - suffix,
  };
}

/**
 * 生成紧凑的、面向模型的行级 diff。
 *
 * Flow: 切行 → LCS 操作序列 → 只保留变更区域 ± 上下文 → 截断输出。
 *
 * @param oldText 旧内容。
 * @param newText 新内容。
 * @param options `fileName` 用于文件头，`context` 是变更两侧保留的行数，
 *                `maxLines` 是预览行数上限。
 * @returns 统一 diff 风格的文本、精确的新增/删除计数、是否被截断。
 *          完整内容在磁盘上；这里只是预览，不承担“证据”职责。
 */
export function diffLines(
  oldText: string,
  newText: string,
  options: { fileName?: string; context?: number; maxLines?: number } = {},
): DiffSummary {
  const fileName = options.fileName ?? "file";
  const context = options.context ?? 2;
  const maxLines = options.maxLines ?? 80;
  const before = splitLines(oldText);
  const after = splitLines(newText);

  if (oldText === newText) return { text: "(no changes)", added: 0, removed: 0, truncated: false };

  if (before.length * after.length > 4_000_000) {
    const { added, removed } = summarizeLineChange(oldText, newText);
    return {
      text: `--- a/${fileName}\n+++ b/${fileName}\n[diff omitted: ${before.length} → ${after.length} lines is too large for a line diff; +${added} -${removed}]`,
      added,
      removed,
      truncated: true,
    };
  }

  const ops = lcsOps(before, after);
  const keep = new Set<number>();
  ops.forEach((op, index) => {
    if (op.kind === " ") return;
    for (let offset = -context; offset <= context; offset += 1) {
      const target = index + offset;
      if (target >= 0 && target < ops.length) keep.add(target);
    }
  });

  const rendered: string[] = [`--- a/${fileName}`, `+++ b/${fileName}`];
  let previous = -2;
  let truncated = false;
  for (let index = 0; index < ops.length; index += 1) {
    if (!keep.has(index)) continue;
    // 两段保留区域之间有空隙时插入省略号，提示中间还有未展示的上下文。
    if (previous >= 0 && index > previous + 1) rendered.push("…");
    if (rendered.length >= maxLines) {
      truncated = true;
      break;
    }
    const op = ops[index]!;
    rendered.push(`${op.kind} ${op.text}`);
    previous = index;
  }
  if (truncated) rendered.push(`[… diff truncated at ${maxLines} lines …]`);

  return {
    text: rendered.join("\n"),
    added: ops.filter((op) => op.kind === "+").length,
    removed: ops.filter((op) => op.kind === "-").length,
    truncated,
  };
}

interface Op {
  /** 行操作类型：公共行、删除行、新增行。 */
  kind: " " | "-" | "+";
  /** 该操作对应的整行文本。 */
  text: string;
}

/**
 * 基于最长公共子序列的行级 diff。
 *
 * @returns 按阅读顺序排列的操作：公共行、删除行、新增行。
 *          DP 表大小为 (行数+1)×(列数+1) 的 Uint32；调用方需先约束输入规模。
 */
function lcsOps(before: string[], after: string[]): Op[] {
  const rows = before.length;
  const cols = after.length;
  const stride = cols + 1;
  const table = new Uint32Array((rows + 1) * stride);

  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i * stride + j] =
        before[i] === after[j]
          ? table[(i + 1) * stride + j + 1]! + 1
          : Math.max(table[(i + 1) * stride + j]!, table[i * stride + j + 1]!);
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (before[i] === after[j]) {
      ops.push({ kind: " ", text: before[i]! });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * stride + j]! >= table[i * stride + j + 1]!) {
      ops.push({ kind: "-", text: before[i]! });
      i += 1;
    } else {
      ops.push({ kind: "+", text: after[j]! });
      j += 1;
    }
  }
  while (i < rows) ops.push({ kind: "-", text: before[i++]! });
  while (j < cols) ops.push({ kind: "+", text: after[j++]! });
  return ops;
}
