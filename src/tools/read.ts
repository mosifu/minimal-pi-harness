import fs from "node:fs";
import type { AgentTool } from "../contracts/tool.js";
import { ToolError } from "../contracts/errors.js";
import { displayPath, resolveWorkspacePath } from "./paths.js";
import { numberArg } from "./args.js";
import { isProbablyBinary } from "./walk.js";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_LINES = 2000;
const MAX_LINE_CHARS = 2000;

/**
 * `read` 工具。
 *
 * Input:  `{ path, offset?, limit? }`；`path` 相对项目根解析。
 * Output: `content` 为带行号的文本加续读脚注；`details` 记录文件真实行数与本次范围。
 * Flow:   参数 → 路径守卫 → 大小/二进制/目录检查 → 行切片 → 单行截断 → 编号。
 */
export const readTool: AgentTool = {
  name: "read",
  description:
    "Read a text file from the project. Returns numbered lines. " +
    "Use offset/limit for large files; the footer tells you how to continue. " +
    "Files larger than 5MB or binary files are refused.",
  readOnly: true,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path relative to the project root." },
      offset: { type: "number", description: "1-based line to start from. Default 1." },
      limit: { type: "number", description: "Maximum lines to return (max 2000). Default 2000." },
    },
    required: ["path"],
  },

  async execute(args, ctx) {
    const absolute = resolveWorkspacePath(ctx.projectRoot, args.path);
    const shown = displayPath(ctx.projectRoot, absolute);

    let stat: fs.Stats;
    try {
      stat = fs.statSync(absolute);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        throw new ToolError(`File not found: ${shown}. Use ls or find to locate it.`, "not_found");
      }
      throw new ToolError(`Cannot read ${shown}: ${code ?? "unknown error"}`, "io_error");
    }

    if (stat.isDirectory()) {
      throw new ToolError(`${shown} is a directory. Use ls to list its contents.`, "invalid_args");
    }
    if (stat.size > MAX_BYTES) {
      throw new ToolError(
        `${shown} is ${(stat.size / 1024 / 1024).toFixed(1)}MB, above the 5MB read limit. ` +
          "Use grep to find the relevant part, or bash (head/sed) to slice it.",
        "invalid_args",
      );
    }
    if (isProbablyBinary(absolute)) {
      throw new ToolError(`${shown} looks binary (contains NUL bytes); refusing to read it as text.`, "invalid_args");
    }

    const text = fs.readFileSync(absolute, "utf8");
    const lines = text.split(/\r?\n/);
    // 末尾换行会切出一个空元素，去掉它，使行号与编辑器显示一致。
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

    if (lines.length === 0) return { content: `(${shown} is empty)` };

    const offset = Math.max(1, numberArg(args, "offset", { fallback: 1, min: 1 }) ?? 1);
    const limit = Math.min(MAX_LINES, numberArg(args, "limit", { fallback: MAX_LINES, min: 1 }) ?? MAX_LINES);
    const start = offset - 1;
    if (start >= lines.length) {
      throw new ToolError(
        `offset ${offset} is past the end of ${shown} (${lines.length} lines).`,
        "invalid_args",
      );
    }

    const slice = lines.slice(start, start + limit);
    const body = slice
      .map((line, index) => {
        const number = String(start + index + 1).padStart(5, " ");
        // 超长单行必须截断，否则一行压缩后的 JS 就能吃掉整个上下文窗口。
        const clipped =
          line.length > MAX_LINE_CHARS
            ? `${line.slice(0, MAX_LINE_CHARS)} … [line truncated, ${line.length} chars total]`
            : line;
        return `${number}\t${clipped}`;
      })
      .join("\n");

    const end = start + slice.length;
    const footer =
      end < lines.length
        ? `\n\n[Showing lines ${start + 1}-${end} of ${lines.length}. Use offset=${end + 1} to continue.]`
        : `\n\n[End of file: ${lines.length} lines]`;

    return {
      content: body + footer,
      details: { path: shown, lines: lines.length, from: start + 1, to: end },
    };
  },
};
