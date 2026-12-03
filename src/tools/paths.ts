// 工作区路径守卫。
//
// 边界声明（必须诚实）：这是一次策略检查，不是 OS 沙箱。它阻止 Agent 因为疏忽
// 或没注意到的符号链接而走出项目；它挡不住一个拿着用户同等权限、蓄意越界的进程。
//
// 检查刻意做成双侧：
//   1. 先规范化项目根（根目录本身也可能位于符号链接之后）；
//   2. 再规范化目标路径——解析“最近的已存在祖先”，因此“通过符号链接目录新建文件”
//      这种绕过同样会被拦住。
//
// 目标路径分三种形态处理：
//   - 已存在          → realpath 解析沿途每一个链接
//   - 悬空符号链接    → 拒绝（往里写会落到无法验证的位置）
//   - 尚不存在        → 规范化最近的祖先，再把剩余路径接回去

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ToolError } from "../contracts/errors.js";

/**
 * 规范化工作区根目录。
 *
 * @param projectRoot 可能是相对路径，也可能本身位于符号链接之后。
 * @returns 真实的绝对路径；根尚不存在时退回 `path.resolve`，
 *          让启动阶段仍能拿到一个可用值。
 */
export function canonicalProjectRoot(projectRoot: string): string {
  try {
    return fs.realpathSync.native(projectRoot);
  } catch {
    return path.resolve(projectRoot);
  }
}

/**
 * 把模型给出的路径解析为工作区内的绝对路径。
 *
 * Flow: 原始输入 → 展开 `~` → 相对根解析 → 规范化目标（已存在 / 悬空链接 / 不存在）
 *       → 包含性检查。
 *
 * @param projectRoot 工作区根；本身也可能是符号链接。
 * @param input       工具调用传入的相对或绝对路径。
 * @returns 已解析所有现存符号链接的绝对路径。
 * @throws ToolError 非字符串抛 `invalid_args`；越界、符号链接逃逸、悬空链接抛
 *         `outside_workspace`；stat 失败抛 `io_error`。
 */
export function resolveWorkspacePath(projectRoot: string, input: unknown): string {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new ToolError("A non-empty `path` argument is required.", "invalid_args");
  }

  const root = canonicalProjectRoot(projectRoot);
  const raw = expandHome(input);
  const target = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(root, raw);
  const canonical = canonicalizeTarget(target, input);

  if (!isInside(root, canonical)) {
    throw new ToolError(
      `Path resolves outside project directory: ${input}. ` +
        `The workspace root is ${root}; use a path inside it.`,
      "outside_workspace",
    );
  }
  return canonical;
}

/**
 * 把绝对路径渲染成面向模型的输出形式。
 *
 * @returns 项目相对路径，分隔符统一为正斜杠；根目录返回 "."。
 *          永不泄漏用户的 home 目录。
 */
export function displayPath(projectRoot: string, absolute: string): string {
  const relative = path.relative(canonicalProjectRoot(projectRoot), absolute);
  if (relative.length === 0) return ".";
  return relative.split(path.sep).join("/");
}

/**
 * 在不要求目标存在的前提下，解析其真实位置。
 *
 * 三种形态分别处理：
 *   - 目标已存在 → realpath 解析沿途所有链接；
 *   - 悬空符号链接 → 拒绝，因为终点无法验证；
 *   - 目标不存在 → 逐级上溯到最近的已存在祖先，先规范化它，再把尾部接回去。
 *     这正好覆盖“通过指向外部的符号链接目录新建文件”。
 */
function canonicalizeTarget(target: string, original: string): string {
  let current = target;
  const tail: string[] = [];

  for (let hops = 0; hops < 128; hops += 1) {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        const parent = path.dirname(current);
        if (parent === current) break;
        tail.unshift(path.basename(current));
        current = parent;
        continue;
      }
      throw new ToolError(`Cannot resolve path ${original}: ${code ?? "unknown error"}`, "io_error");
    }

    if (stat.isSymbolicLink()) {
      let resolved: string;
      try {
        resolved = fs.realpathSync.native(current);
      } catch {
        throw new ToolError(
          `Refusing to follow a broken symlink: ${original}. ` +
            "Its final destination cannot be verified, so a write could land outside the workspace.",
          "outside_workspace",
        );
      }
      return path.join(resolved, ...tail);
    }

    return path.join(fs.realpathSync.native(current), ...tail);
  }

  return path.resolve(target);
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function expandHome(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}
