import fs from "node:fs";
import path from "node:path";
import type { AgentTool } from "../contracts/tool.js";
import { ToolError } from "../contracts/errors.js";
import { displayPath, resolveWorkspacePath } from "./paths.js";
import { numberArg, stringArg } from "./args.js";
import { walkFiles } from "./walk.js";
import { globMatcher } from "./glob.js";

/**
 * `find` 工具。
 *
 * Input:  `{ pattern, path?, maxResults? }`；`pattern` 是 glob，其中 `**` 跨目录，
 *         `*`/`?` 只在单层目录内匹配。
 * Output: 排序后的项目相对路径；触达上限时附说明。
 * Flow:   守卫搜索根 → 遍历 → 用相对路径匹配 → 排序 → 截断。
 */
export const findTool: AgentTool = {
  name: "find",
  description:
    "Find files by glob pattern, e.g. \"**/*.ts\" or \"src/**/test*.js\". " +
    "Returns sorted project-relative paths. Search is bounded to the project.",
  readOnly: true,
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: 'Glob pattern, e.g. "**/*.ts".' },
      path: { type: "string", description: "Directory to search from. Default: project root." },
      maxResults: { type: "number", description: "Max paths (default 200, max 1000)." },
    },
    required: ["pattern"],
  },

  async execute(args, ctx) {
    const pattern = stringArg(args, "pattern", { required: true });
    const maxResults = numberArg(args, "maxResults", { fallback: 200, min: 1, max: 1000 })!;
    const base = args.path ? resolveWorkspacePath(ctx.projectRoot, args.path) : resolveWorkspacePath(ctx.projectRoot, ".");

    let stat: fs.Stats;
    try {
      stat = fs.statSync(base);
    } catch {
      throw new ToolError(`Search path does not exist: ${displayPath(ctx.projectRoot, base)}`, "not_found");
    }
    if (!stat.isDirectory()) {
      throw new ToolError(`${displayPath(ctx.projectRoot, base)} is not a directory.`, "invalid_args");
    }

    const matcher = globMatcher(pattern);
    const matches: string[] = [];
    for (const file of walkFiles(base, { maxFiles: 20_000, signal: ctx.signal })) {
      if (ctx.signal.aborted) break;
      const relative = path.relative(base, file).split(path.sep).join("/");
      if (!matcher(relative)) continue;
      matches.push(displayPath(ctx.projectRoot, file));
      if (matches.length >= maxResults) break;
    }

    matches.sort((a, b) => a.localeCompare(b));
    if (matches.length === 0) {
      return {
        content: `No files match "${pattern}" under ${displayPath(ctx.projectRoot, base)}.`,
        details: { matches: 0 },
      };
    }

    const note = matches.length >= maxResults ? `\n\n[stopped at ${maxResults} paths]` : "";
    return { content: matches.join("\n") + note, details: { matches: matches.length } };
  },
};
