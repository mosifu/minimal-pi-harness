import fs from "node:fs";
import path from "node:path";
import type { AgentTool } from "../contracts/tool.js";
import { ToolError } from "../contracts/errors.js";
import { displayPath, resolveWorkspacePath } from "./paths.js";
import { stringArg } from "./args.js";
import { splitLines, summarizeLineChange } from "./diff.js";

/**
 * `write` 工具。
 *
 * Input:  `{ path, content }`。
 * Output: `content` 为一行报告（`Created …` 或 `Wrote … +a -d`）；
 *         `details` 带行数与增删量。
 * Flow:   路径守卫 → 读取旧内容（若存在）→ mkdir -p → 覆盖写入 →
 *         对比新旧内容生成报告。按设计，覆盖就是整文件覆盖。
 */
export const writeTool: AgentTool = {
  name: "write",
  description:
    "Create a file, or replace a file's entire content. Parent directories are created. " +
    "Prefer edit for changing part of an existing file. Returns the line delta versus previous content.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path relative to the project root." },
      content: { type: "string", description: "Full file content to write." },
    },
    required: ["path", "content"],
  },

  async execute(args, ctx) {
    const absolute = resolveWorkspacePath(ctx.projectRoot, args.path);
    const shown = displayPath(ctx.projectRoot, absolute);
    const content = stringArg(args, "content", { required: true, fallback: undefined });

    let previous: string | undefined;
    try {
      const stat = fs.statSync(absolute);
      if (stat.isDirectory()) {
        throw new ToolError(`${shown} is a directory; refusing to overwrite it with a file.`, "invalid_args");
      }
      previous = fs.readFileSync(absolute, "utf8");
    } catch (cause) {
      if (cause instanceof ToolError) throw cause;
      const code = (cause as NodeJS.ErrnoException).code;
      // 只有“文件不存在”是预期情况；其余 I/O 错误必须如实上报。
      if (code !== "ENOENT") {
        throw new ToolError(`Cannot inspect ${shown}: ${code ?? "unknown error"}`, "io_error");
      }
    }

    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content, "utf8");

    const lines = splitLines(content).length;
    if (previous === undefined) {
      return {
        content: `Created ${shown} (${lines} lines).`,
        details: { path: shown, lines, created: true },
      };
    }
    const { added, removed } = summarizeLineChange(previous, content);
    return {
      content: `Wrote ${shown} (${lines} lines, +${added} -${removed} vs previous content).`,
      details: { path: shown, lines, added, removed },
    };
  },
};
