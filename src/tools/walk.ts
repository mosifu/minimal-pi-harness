import fs from "node:fs";
import path from "node:path";

/** 对编码 Agent 无用、且遍历代价高的目录，一律剪枝。 */
export const DEFAULT_IGNORES = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".cache",
  ".turbo",
  ".venv",
  "__pycache__",
]);

export interface WalkOptions {
  /** 是否把目录也加入结果；默认为 false，只返回文件。 */
  includeDirs?: boolean;
  /** 结果数量上限，防止超大仓库拖垮一次工具调用。 */
  maxFiles?: number;
  /** 递归深度上限。 */
  maxDepth?: number;
  /** 中止信号；在每个条目之间检查。 */
  signal?: AbortSignal;
}

/**
 * 确定性的递归遍历：条目排序、忽略目录剪枝、不跟随符号链接目录
 * （路径守卫本来也会拒绝逃逸，不跟随还能保证遍历一定终止）。
 *
 * @param root    起始目录。
 * @param options `includeDirs` 同时返回目录；`maxFiles`/`maxDepth` 限定规模；
 *                `signal` 在条目之间检查并中止。
 * @returns 绝对路径列表。
 */
export function walkFiles(root: string, options: WalkOptions = {}): string[] {
  const { includeDirs = false, maxFiles = 20_000, maxDepth = 24, signal } = options;
  const results: string[] = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];

  while (stack.length > 0 && results.length < maxFiles) {
    if (signal?.aborted) break;
    const { dir, depth } = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (signal?.aborted) break;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (DEFAULT_IGNORES.has(entry.name)) continue;
        if (includeDirs) results.push(absolute);
        if (depth < maxDepth) stack.push({ dir: absolute, depth: depth + 1 });
      } else if (entry.isFile()) {
        results.push(absolute);
      }
    }
  }

  return results;
}

/** 启发式判断：前 8KB 内出现 NUL 字节即视为二进制文件。 */
export function isProbablyBinary(filePath: string): boolean {
  let fd: number | undefined;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) return false;
    fd = fs.openSync(filePath, "r");
    const buffer = Buffer.alloc(Math.min(8000, stat.size));
    const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
    for (let index = 0; index < read; index += 1) {
      if (buffer[index] === 0) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
