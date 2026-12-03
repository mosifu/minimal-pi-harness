/**
 * 工具测试。
 *
 * 每个用例跑在一次性临时目录里，因此断言可以直接检查磁盘本身，
 * 而不只是模型收到的文本。路径守卫用例会创建真实符号链接；
 * Windows 拒绝该权限时自动跳过（越界用例仍然覆盖边界）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolContext } from "../src/contracts/tool.js";
import { readTool } from "../src/tools/read.js";
import { writeTool } from "../src/tools/write.js";
import { editTool } from "../src/tools/edit.js";
import { bashTool } from "../src/tools/bash.js";
import { grepTool } from "../src/tools/grep.js";
import { findTool } from "../src/tools/find.js";
import { lsTool } from "../src/tools/ls.js";
import { resolveWorkspacePath } from "../src/tools/paths.js";

let root: string;
let ctx: ToolContext;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-tools-"));
  ctx = { projectRoot: root, signal: new AbortController().signal };
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("read", () => {
  it("numbers lines and offers a continuation offset", async () => {
    fs.writeFileSync(path.join(root, "notes.txt"), "one\ntwo\nthree\nfour\n");
    const result = await readTool.execute({ path: "notes.txt", offset: 2, limit: 2 }, ctx);
    expect(result.content).toContain("    2\ttwo");
    expect(result.content).toContain("    3\tthree");
    expect(result.content).toContain("Use offset=4 to continue");
    expect(result.content).not.toContain("four");
  });

  it("explains a missing file instead of leaking errno", async () => {
    await expect(readTool.execute({ path: "nope.txt" }, ctx)).rejects.toThrow(/File not found/);
  });

  it("refuses to read a directory", async () => {
    fs.mkdirSync(path.join(root, "src"));
    await expect(readTool.execute({ path: "src" }, ctx)).rejects.toThrow(/is a directory/);
  });
});

describe("write", () => {
  it("creates parent directories and reports a creation", async () => {
    const result = await writeTool.execute(
      { path: "src/deep/new.ts", content: "export const a = 1;\n" },
      ctx,
    );
    expect(result.content).toContain("Created src/deep/new.ts (1 lines)");
    expect(fs.readFileSync(path.join(root, "src/deep/new.ts"), "utf8")).toContain("a = 1");
  });

  it("reports the delta when overwriting", async () => {
    fs.writeFileSync(path.join(root, "a.txt"), "a\nb\nc\n");
    const result = await writeTool.execute({ path: "a.txt", content: "a\nB\nc\nd\n" }, ctx);
    expect(result.content).toContain("+2 -1");
  });
});

describe("edit", () => {
  it("refuses ambiguous matches and leaves the file untouched", async () => {
    const file = path.join(root, "dup.ts");
    const original = "const x = 1;\nconst x = 1;\n";
    fs.writeFileSync(file, original);

    await expect(
      editTool.execute({ path: "dup.ts", oldText: "const x = 1;", newText: "const x = 2;" }, ctx),
    ).rejects.toThrow(/matches 2 places/);
    expect(fs.readFileSync(file, "utf8")).toBe(original);
  });

  it("replaces a unique match and returns a diff", async () => {
    fs.writeFileSync(path.join(root, "a.ts"), "function main() {\n  return 1;\n}\n");
    const result = await editTool.execute(
      { path: "a.ts", oldText: "  return 1;", newText: "  return 2;" },
      ctx,
    );
    expect(result.content).toContain("+1 -1");
    expect(result.content).toContain("-   return 1;");
    expect(result.content).toContain("+   return 2;");
    expect(fs.readFileSync(path.join(root, "a.ts"), "utf8")).toContain("return 2");
  });

  it("asks for exact text when nothing matches", async () => {
    fs.writeFileSync(path.join(root, "a.ts"), "const a = 1;\n");
    await expect(
      editTool.execute({ path: "a.ts", oldText: "const a = 2;", newText: "x" }, ctx),
    ).rejects.toThrow(/copy the exact text/);
  });
});

describe("bash", () => {
  it("reports a non-zero exit code in the text, not as an error flag", async () => {
    const result = await bashTool.execute({ command: 'node -e "process.exit(3)"' }, ctx);
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain("[exit code: 3]");
  });

  it("captures stdout", async () => {
    const result = await bashTool.execute({ command: 'node -e "console.log(\'hello\')"' }, ctx);
    expect(result.content.trim()).toBe("hello");
  });

  it("rejects a cwd outside the workspace", async () => {
    await expect(bashTool.execute({ command: "echo hi", cwd: ".." }, ctx)).rejects.toThrow(
      /outside project directory/,
    );
  });
});

describe("search tools", () => {
  it("grep filters by include glob", async () => {
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src/a.ts"), "const needle = 1;\n");
    fs.writeFileSync(path.join(root, "src/b.js"), "const needle = 2;\n");

    const onlyTs = await grepTool.execute({ pattern: "needle", include: "*.ts" }, ctx);
    expect(onlyTs.content).toContain("src/a.ts:1");
    expect(onlyTs.content).not.toContain("src/b.js");
  });

  it("find supports ** globs and sorts results", async () => {
    fs.mkdirSync(path.join(root, "src/nested"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/b.ts"), "");
    fs.writeFileSync(path.join(root, "src/nested/a.ts"), "");
    fs.writeFileSync(path.join(root, "src/c.js"), "");

    const result = await findTool.execute({ pattern: "**/*.ts" }, ctx);
    expect(result.content.split("\n")).toEqual(["src/b.ts", "src/nested/a.ts"]);
  });

  it("ls lists directories before files", async () => {
    fs.mkdirSync(path.join(root, "zdir"));
    fs.writeFileSync(path.join(root, "a.txt"), "x");
    const result = await lsTool.execute({}, ctx);
    const lines = result.content.split("\n").slice(1);
    expect(lines[0]).toBe("zdir/");
    expect(lines[1]).toContain("a.txt");
  });
});

describe("workspace guard", () => {
  it("rejects traversal outside the project", () => {
    expect(() => resolveWorkspacePath(root, "../escape.txt")).toThrow(/outside project directory/);
  });

  it("rejects a symlink that points outside", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-outside-"));
    try {
      try {
        fs.symlinkSync(outside, path.join(root, "link"), "junction");
      } catch {
        return; // Windows without symlink privilege: covered by the traversal test above.
      }
      expect(() => resolveWorkspacePath(root, "link/secret.txt")).toThrow(/outside project directory/);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("rejects a broken symlink", () => {
    try {
      fs.symlinkSync(path.join(root, "missing-target"), path.join(root, "broken"), "file");
    } catch {
      return;
    }
    expect(() => resolveWorkspacePath(root, "broken")).toThrow(/broken symlink/);
  });
});
