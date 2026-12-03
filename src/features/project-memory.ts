import fs from "node:fs";
import path from "node:path";

/**
 * 项目记忆读取器。
 *
 * 读取项目根的 TINY.md（兼容 AGENTS.md / CLAUDE.md），注入系统提示词。
 * 这是"上下文来源"的工程化：模型不该靠猜项目结构，而应读到仓库自带的约定。
 *
 * Flow: projectRoot → 逐个候选文件名 → 非空内容拼接 → 系统提示词片段。
 *
 * @param projectRoot 工作区根目录。
 * @returns 合并后的记忆文本；没有任何文件时返回 undefined。
 */
export function readProjectMemory(projectRoot: string): string | undefined {
  const parts: string[] = [];
  for (const name of ["TINY.md", "AGENTS.md", "CLAUDE.md"]) {
    try {
      const text = fs.readFileSync(path.join(projectRoot, name), "utf8").trim();
      if (text.length > 0) parts.push(`### ${name}\n\n${text}`);
    } catch {
      // 文件不存在是正常情况。
    }
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

/**
 * 构造完整系统提示词。
 *
 * @param base       基础角色说明。
 * @param projectRoot 工作区根。
 * @param extras      额外约束（如 PLAN MODE）。
 * @returns 注入项目记忆后的系统提示词。
 */
export function buildSystemPrompt(
  base: string,
  projectRoot: string,
  extras: readonly string[] = [],
): string {
  const sections = [base, ...extras];
  const memory = readProjectMemory(projectRoot);
  if (memory) sections.push("## Project memory\n" + memory);
  return sections.filter(Boolean).join("\n\n");
}
