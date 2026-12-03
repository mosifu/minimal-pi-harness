import fs from "node:fs";
import type { AgentTool } from "../contracts/tool.js";
import { ToolError } from "../contracts/errors.js";
import { displayPath, resolveWorkspacePath } from "./paths.js";

const MAX_ENTRIES = 200;

/**
 * `ls` 工具。
 *
 * Input:  `{ path? }`，缺省为项目根。
 * Output: 首行为目录/文件计数，随后目录在前（带 `/`）、文件带大小、
 *         符号链接带目标路径。
 * Flow:   守卫路径 → readdir → 分类排序 → 截断到 200 条。
 */
export const lsTool: AgentTool = {
  name: "ls",
  description:
    "List a directory: directories first, then files with sizes. " +
    "Use it to orient yourself before reading or searching.",
  readOnly: true,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Directory relative to the project root. Default: root." },
    },
    required: [],
  },

  async execute(args, ctx) {
    const absolute = args.path
      ? resolveWorkspacePath(ctx.projectRoot, args.path)
      : resolveWorkspacePath(ctx.projectRoot, ".");
    const shown = displayPath(ctx.projectRoot, absolute);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absolute, { withFileTypes: true });
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === "ENOENT") throw new ToolError(`Directory not found: ${shown}`, "not_found");
      if (code === "ENOTDIR") throw new ToolError(`${shown} is a file, not a directory.`, "invalid_args");
      throw new ToolError(`Cannot list ${shown}: ${code ?? "unknown error"}`, "io_error");
    }

    if (entries.length === 0) return { content: `(${shown} is empty)` };

    const directories: string[] = [];
    const files: string[] = [];

    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      try {
        if (entry.isDirectory()) {
          directories.push(`${entry.name}/`);
        } else if (entry.isSymbolicLink()) {
          let target = "?";
          try {
            target = fs.readlinkSync(`${absolute}/${entry.name}`);
          } catch {
            // 读不到链接目标时保留 "?"，不让一个坏链接拖垮整次列目录。
          }
          files.push(`${entry.name}@ -> ${target}`);
        } else {
          const stat = fs.statSync(`${absolute}/${entry.name}`);
          files.push(`${entry.name}  (${formatSize(stat.size)})`);
        }
      } catch {
        files.push(`${entry.name}  (unreadable)`);
      }
    }

    const all = [...directories, ...files];
    const shownEntries = all.slice(0, MAX_ENTRIES);
    const note = all.length > MAX_ENTRIES ? `\n\n[${all.length - MAX_ENTRIES} more entries not shown]` : "";

    return {
      content: `${shown} (${directories.length} dirs, ${files.length} files)\n${shownEntries.join("\n")}${note}`,
      details: { path: shown, dirs: directories.length, files: files.length },
    };
  },
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
