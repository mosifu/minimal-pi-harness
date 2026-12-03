import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readProjectMemory, buildSystemPrompt } from "../src/features/project-memory.js";

describe("项目记忆", () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-memory-"));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("没有记忆文件时返回 undefined", () => {
    expect(readProjectMemory(root)).toBeUndefined();
  });

  it("读取 TINY.md 并注入系统提示词", () => {
    fs.writeFileSync(path.join(root, "TINY.md"), "# Project\nUse pnpm.");
    const memory = readProjectMemory(root);
    expect(memory).toContain("TINY.md");
    expect(memory).toContain("Use pnpm.");

    const prompt = buildSystemPrompt("You are TinyCode.", root, ["PLAN MODE"]);
    expect(prompt).toContain("You are TinyCode.");
    expect(prompt).toContain("PLAN MODE");
    expect(prompt).toContain("## Project memory");
    expect(prompt).toContain("Use pnpm.");
  });

  it("兼容 AGENTS.md 与 CLAUDE.md，并忽略空文件", () => {
    fs.writeFileSync(path.join(root, "AGENTS.md"), "  \n ");
    fs.writeFileSync(path.join(root, "CLAUDE.md"), "Claude notes.");
    const memory = readProjectMemory(root);
    expect(memory).toContain("CLAUDE.md");
    expect(memory).toContain("Claude notes.");
    expect(memory).not.toContain("### AGENTS.md");
  });

  it("TINY.md 优先，多个文件按固定顺序合并", () => {
    fs.writeFileSync(path.join(root, "TINY.md"), "Tiny notes.");
    fs.writeFileSync(path.join(root, "AGENTS.md"), "Agent notes.");
    const memory = readProjectMemory(root);
    expect(memory!.indexOf("TINY.md")).toBeLessThan(memory!.indexOf("AGENTS.md"));
  });
});
