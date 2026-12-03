import fs from "node:fs";
import type { AgentTool } from "../contracts/tool.js";
import { ToolError } from "../contracts/errors.js";
import { displayPath, resolveWorkspacePath } from "./paths.js";
import { booleanArg, stringArg } from "./args.js";
import { diffLines } from "./diff.js";

const MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * `edit` 工具。
 *
 * Input:  `{ path, oldText, newText, replaceAll? }`；`oldText` 必须从上一次 read
 *         的结果里逐字复制，包含缩进。
 * Output: `content` 报告替换次数与截断后的 diff 预览；`details` 带次数与行级增删。
 * Flow:   路径守卫 → 读取 → 统计匹配次数（0 次失败；多于 1 次且未开 replaceAll
 *         也失败）→ 替换 → 写回 → 对比新旧内容。
 */
export const editTool: AgentTool = {
  name: "edit",
  description:
    "Replace exact text in a file. oldText must match exactly once, including indentation; " +
    "if it matches several places the edit is refused unless replaceAll is true. " +
    "Read the file first and copy the text verbatim. Returns a diff preview.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path relative to the project root." },
      oldText: { type: "string", description: "Exact text to find (copy it from a read)." },
      newText: { type: "string", description: "Replacement text. Empty string deletes the match." },
      replaceAll: { type: "boolean", description: "Replace every match. Default false." },
    },
    required: ["path", "oldText", "newText"],
  },

  async execute(args, ctx) {
    const absolute = resolveWorkspacePath(ctx.projectRoot, args.path);
    const shown = displayPath(ctx.projectRoot, absolute);
    const oldText = stringArg(args, "oldText", { required: true, fallback: undefined });
    const newText = stringArg(args, "newText", { required: true, fallback: undefined });
    const replaceAll = booleanArg(args, "replaceAll", false);

    if (oldText.length === 0) {
      throw new ToolError("oldText must not be empty; use write to create a file.", "invalid_args");
    }
    if (oldText === newText) {
      throw new ToolError("oldText and newText are identical; nothing to do.", "invalid_args");
    }

    let original: string;
    try {
      const stat = fs.statSync(absolute);
      if (stat.isDirectory()) {
        throw new ToolError(`${shown} is a directory; edit only works on files.`, "invalid_args");
      }
      if (stat.size > MAX_FILE_BYTES) {
        throw new ToolError(`${shown} is too large to edit safely (>5MB).`, "invalid_args");
      }
      original = fs.readFileSync(absolute, "utf8");
    } catch (cause) {
      if (cause instanceof ToolError) throw cause;
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        throw new ToolError(`File not found: ${shown}. Use read to confirm the path.`, "not_found");
      }
      throw new ToolError(`Cannot read ${shown}: ${code ?? "unknown error"}`, "io_error");
    }

    const occurrences = countOccurrences(original, oldText);
    if (occurrences === 0) {
      throw new ToolError(
        `oldText was not found in ${shown}. Read the file again and copy the exact text, including indentation.`,
        "invalid_args",
      );
    }
    // 多处匹配时拒绝猜测：猜错会静默改到错误的调用点，代价远高于让模型补上下文。
    if (occurrences > 1 && !replaceAll) {
      throw new ToolError(
        `oldText matches ${occurrences} places in ${shown}; refusing to guess. ` +
          "Include more surrounding lines so the match is unique, or pass replaceAll: true to change every occurrence.",
        "invalid_args",
      );
    }

    const updated = replaceAll
      ? original.split(oldText).join(newText)
      : original.replace(oldText, newText);

    fs.writeFileSync(absolute, updated, "utf8");
    const diff = diffLines(original, updated, { fileName: shown });

    return {
      content:
        `Edited ${shown}: replaced ${occurrences} occurrence${occurrences === 1 ? "" : "s"} ` +
        `(+${diff.added} -${diff.removed} lines).\n\n${diff.text}`,
      details: {
        path: shown,
        occurrences,
        added: diff.added,
        removed: diff.removed,
        truncated: diff.truncated,
      },
    };
  },
};

/**
 * 统计不重叠匹配次数。
 *
 * @param haystack 被搜索的全文。
 * @param needle   要查找的片段，必须非空（调用方已保证）。
 * @returns 出现次数；匹配后指针跳过整个 needle，避免自重叠重复计数。
 */
function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}
