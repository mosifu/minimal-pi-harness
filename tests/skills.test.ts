import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseFrontmatter, loadSkillFile } from "../src/skills/loader.js";
import { SkillRegistry, createLoadSkillTool } from "../src/skills/registry.js";

const SKILL_TEXT = `---
name: code-review
description: Review code changes for correctness.
---

# Code Review

1. Read the files fully.
2. Check correctness first.
`;

describe("SKILL.md 解析", () => {
  it("拆出 frontmatter 与正文", () => {
    const { meta, body } = parseFrontmatter(SKILL_TEXT);
    expect(meta.name).toBe("code-review");
    expect(meta.description).toBe("Review code changes for correctness.");
    expect(body).toContain("# Code Review");
    expect(body).not.toContain("---");
  });

  it("无 frontmatter 时全文作正文", () => {
    const { meta, body } = parseFrontmatter("# Just a body");
    expect(meta).toEqual({});
    expect(body).toBe("# Just a body");
  });

  it("目录名作为缺省 name", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "skill-default-"));
    const dir = path.join(root, "my-skill");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "SKILL.md"), "# Body without frontmatter");
    const skill = loadSkillFile(path.join(dir, "SKILL.md"));
    expect(skill?.name).toBe("my-skill");
    expect(skill?.body).toContain("# Body");
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("技能发现与注册表", () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "skills-test-"));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  function addSkill(name: string, text = SKILL_TEXT): void {
    const dir = path.join(root, "skills", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), text);
  }

  it("发现技能并只把元数据放进索引", () => {
    addSkill("code-review");
    const registry = new SkillRegistry();
    registry.discover(root);

    expect(registry.size).toBe(1);
    const summary = registry.summaryText();
    expect(summary).toContain("code-review: Review code changes for correctness.");
    // 正文不进索引——这是渐进披露的核心。
    expect(summary).not.toContain("# Code Review");
    expect(summary).not.toContain("Read the files fully");
  });

  it("load_skill 工具按需返回正文", async () => {
    addSkill("code-review");
    const registry = new SkillRegistry();
    registry.discover(root);
    const tool = createLoadSkillTool(registry);

    const result = await tool.execute({ name: "code-review" }, {
      projectRoot: root,
      signal: new AbortController().signal,
    });
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain("# Code Review");
    expect(result.content).toContain("Read the files fully");
  });

  it("未知技能返回可行动错误", async () => {
    addSkill("code-review");
    const registry = new SkillRegistry();
    registry.discover(root);
    const tool = createLoadSkillTool(registry);

    const result = await tool.execute({ name: "missing" }, {
      projectRoot: root,
      signal: new AbortController().signal,
    });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("code-review");
  });

  it("多个技能按名称排序，菜单稳定", () => {
    // 用目录名作 name（无 frontmatter），避免同名覆盖干扰排序断言。
    addSkill("zeta", "# Zeta body");
    addSkill("alpha", "# Alpha body");
    const registry = new SkillRegistry();
    registry.discover(root);
    expect(registry.list().map((s) => s.name)).toEqual(["alpha", "zeta"]);
  });

  it("空技能目录不产生条目", () => {
    const registry = new SkillRegistry();
    registry.discover(root);
    expect(registry.size).toBe(0);
    expect(registry.summaryText()).toBe("");
  });
});
