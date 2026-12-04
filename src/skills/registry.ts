import os from "node:os";
import path from "node:path";
import type { AgentTool } from "../contracts/tool.js";
import { discoverSkills, type Skill } from "./loader.js";

/**
 * 技能注册表：发现技能并提供渐进披露。
 *
 * Flow: 用户级目录 → 项目级目录（后者覆盖前者） → 扁平菜单。
 * 启动时只有 summary() 进入系统提示词；完整正文由 load_skill 工具按需取回。
 */
export class SkillRegistry {
  private readonly skills = new Map<string, Skill>();
  private readonly roots: string[] = [];

  /**
   * 发现技能。
   *
   * @param projectRoot 项目根，技能位于 `<root>/skills/<name>/SKILL.md`（可随仓库提交）。
   * @returns 排序后的技能列表；项目级同名技能覆盖用户级。
   */
  discover(projectRoot: string): Skill[] {
    this.skills.clear();
    const userRoot = path.join(os.homedir(), ".minipi", "skills");
    const projectSkillsRoot = path.join(projectRoot, "skills");
    this.roots.length = 0;
    this.roots.push(userRoot, projectSkillsRoot);

    // 后遍历者覆盖前者：项目级优先。
    for (const root of this.roots) {
      for (const skill of discoverSkills(root)) this.skills.set(skill.name, skill);
    }
    return this.list();
  }

  /** 排序后的全部技能；插入顺序稳定，保证模型每次看到的菜单一致。 */
  list(): Skill[] {
    return [...this.skills.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name: string): Skill | undefined {
    return this.skills.get(name);
  }

  get size(): number {
    return this.skills.size;
  }

  /**
   * 生成进入系统提示词的索引。
   *
   * @returns `name: description` 形式的一行一条文本；无技能时返回空串。
   */
  summaryText(): string {
    return this.list()
      .map((skill) => `- ${skill.name}: ${skill.description || "(no description)"}`)
      .join("\n");
  }
}

/**
 * load_skill 工具：按名字取回技能正文。
 *
 * 它是一件普通工具，不设特殊通路——这样权限、事件、日志都自动适用。
 */
export function createLoadSkillTool(registry: SkillRegistry): AgentTool {
  return {
    name: "load_skill",
    description:
      "Load the full instructions of a discovered skill by name. " +
      "Use when a listed skill matches the current task.",
    readOnly: true,
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Skill name as listed in the system prompt",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
    execute: async (args) => {
      const name = String(args.name ?? "");
      const skill = registry.get(name);
      if (!skill) {
        const available = registry.list().map((entry) => entry.name).join(", ");
        return {
          content: available.length > 0
            ? `Unknown skill "${name}". Available skills: ${available}`
            : `Unknown skill "${name}". No skills are installed.`,
          isError: true,
        };
      }
      return {
        content: `# Skill: ${skill.name}\n(from ${skill.path})\n\n${skill.body}`,
        details: { skill: skill.name },
      };
    },
  };
}
