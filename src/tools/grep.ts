import fs from "node:fs";
import path from "node:path";
import type { AgentTool } from "../contracts/tool.js";
import { ToolError } from "../contracts/errors.js";
import { displayPath, resolveWorkspacePath } from "./paths.js";
import { booleanArg, numberArg, stringArg } from "./args.js";
import { isProbablyBinary, walkFiles } from "./walk.js";
import { globMatcher } from "./glob.js";

const MAX_FILE_BYTES = 2 * 1024 * 1024;

/**
 * `grep` 工具。
 *
 * Input:  `{ pattern, path?, include?, maxResults?, caseSensitive? }`。
 * Output: `path:line: text` 形式的命中行；被截断或跳过大文件时追加说明；
 *         `details` 带命中数与扫描文件数。
 * Flow:   编译正则 → 守卫搜索根路径 → 遍历 → include glob 过滤 →
 *         大小/二进制过滤 → 逐行扫描 → 截断。
 */
export const grepTool: AgentTool = {
  name: "grep",
  description:
    "Search file contents with a JavaScript regular expression. " +
    "Read-only, skips node_modules/.git/dist and binary files. " +
    "Returns `path:line: text`. Use `include` (e.g. \"*.ts\") to narrow the file set.",
  readOnly: true,
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "JavaScript regular expression." },
      path: { type: "string", description: "Directory or file to search. Default: project root." },
      include: { type: "string", description: 'Glob filter for file names, e.g. "*.ts".' },
      maxResults: { type: "number", description: "Max matches (default 100, max 500)." },
      caseSensitive: { type: "boolean", description: "Default false (case-insensitive)." },
    },
    required: ["pattern"],
  },

  async execute(args, ctx) {
    const pattern = stringArg(args, "pattern", { required: true });
    const caseSensitive = booleanArg(args, "caseSensitive", false);
    const maxResults = numberArg(args, "maxResults", { fallback: 100, min: 1, max: 500 })!;

    let regex: RegExp;
    try {
      regex = new RegExp(pattern, caseSensitive ? "" : "i");
    } catch (cause) {
      throw new ToolError(
        `Invalid regular expression: ${(cause as Error).message}. Escape special characters like ( ) [ ] . * + ?`,
        "invalid_args",
      );
    }

    const base = args.path ? resolveWorkspacePath(ctx.projectRoot, args.path) : resolveWorkspacePath(ctx.projectRoot, ".");
    const include = typeof args.include === "string" && args.include.length > 0 ? args.include : undefined;
    const includeMatcher = include ? globMatcher(include) : undefined;

    let files: string[];
    try {
      const stat = fs.statSync(base);
      files = stat.isDirectory() ? walkFiles(base, { signal: ctx.signal }) : [base];
    } catch {
      throw new ToolError(`Search path does not exist: ${displayPath(ctx.projectRoot, base)}`, "not_found");
    }

    const hits: string[] = [];
    let scanned = 0;
    let skippedLarge = 0;
    let truncated = false;

    for (const file of files) {
      if (ctx.signal.aborted) break;
      const relative = toPosix(path.relative(ctx.projectRoot, file));
      // include 既可能写成 "*.ts"（只匹配文件名），也可能写成 "src/**/*.ts"，
      // 因此相对路径和 basename 各试一次。
      if (includeMatcher && !includeMatcher(relative) && !includeMatcher(path.basename(relative))) continue;

      let stat: fs.Stats;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      if (stat.size > MAX_FILE_BYTES) {
        skippedLarge += 1;
        continue;
      }
      if (isProbablyBinary(file)) continue;

      let text: string;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        continue;
      }
      scanned += 1;

      const lines = text.split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]!;
        if (!regex.test(line)) continue;
        const clipped = line.length > 300 ? `${line.slice(0, 300)}…` : line;
        hits.push(`${displayPath(ctx.projectRoot, file)}:${index + 1}: ${clipped.trim()}`);
        if (hits.length >= maxResults) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
    }

    if (hits.length === 0) {
      return {
        content: `No matches for /${pattern}/${caseSensitive ? "" : "i"} in ${displayPath(ctx.projectRoot, base)}${
          include ? ` (include: ${include})` : ""
        }. Scanned ${scanned} files.`,
        details: { matches: 0, scanned },
      };
    }

    const notes: string[] = [];
    if (truncated) notes.push(`[stopped at ${maxResults} matches — narrow the pattern or raise maxResults]`);
    if (skippedLarge > 0) notes.push(`[skipped ${skippedLarge} files larger than 2MB]`);

    return {
      content: [...hits, ...(notes.length ? ["", ...notes] : [])].join("\n"),
      details: { matches: hits.length, scanned, truncated },
    };
  },
};

function toPosix(value: string): string {
  return value.split(path.sep).join("/");
}
