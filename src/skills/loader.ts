import fs from "node:fs";
import path from "node:path";

/**
 * 技能定义。
 *
 * 正文按需加载：系统提示词只放 name + description，模型判断相关时才读 body。
 */
export interface Skill {
  /** 技能名，来自 frontmatter 的 name，缺省用目录名。 */
  name: string;
  /** 一句话说明用途，进入系统提示词索引。 */
  description: string;
  /** SKILL.md 的绝对路径，用于诊断与去重。 */
  path: string;
  /** frontmatter 之后的 Markdown 正文，加载时才进入上下文。 */
  body: string;
}

/**
 * 解析 SKILL.md 的 frontmatter。
 *
 * Flow: 原始文本 → 匹配开头 --- 块 → 拆 key:value → 剩余部分作正文。
 * 只支持一层简单键值，不引入 YAML 依赖——技能元数据不需要复杂结构。
 *
 * @param raw SKILL.md 全文。
 * @returns meta 键值表与正文；无 frontmatter 时 meta 为空、正文为全文。
 */
export function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) return { meta: {}, body: raw };

  const meta: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key) meta[key] = value;
  }
  return { meta, body: match[2]!.trim() };
}

/**
 * 读取单个 SKILL.md。
 *
 * @param skillFile SKILL.md 路径。
 * @returns Skill；文件缺失返回 undefined；正文为空视为无效技能。
 */
export function loadSkillFile(skillFile: string): Skill | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(skillFile, "utf8");
  } catch {
    return undefined;
  }
  const { meta, body } = parseFrontmatter(raw);
  if (body.length === 0) return undefined;
  return {
    name: meta.name || path.basename(path.dirname(skillFile)),
    description: meta.description || "",
    path: skillFile,
    body,
  };
}

/**
 * 发现一个根目录下的技能（非递归：<root>/<name>/SKILL.md）。
 *
 * 副作用：只读文件系统。目录不存在返回空数组，不抛异常。
 *
 * @param root 技能根目录。
 * @returns 按目录名排序的技能列表。
 */
export function discoverSkills(root: string): Skill[] {
  const skills: Skill[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return skills;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skill = loadSkillFile(path.join(root, entry.name, "SKILL.md"));
    if (skill) skills.push(skill);
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}
