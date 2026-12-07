import { describe, expect, it } from "vitest";
import { USAGE } from "../src/cli/usage.js";

/** 从 index.ts 的参数解析中抽取所有已实现的开关。 */
const IMPLEMENTED_FLAGS = [
  "--help", "-h", "--version", "-v", "-p", "--print", "--mock",
  "--model", "--base-url", "--permission-mode", "--plan", "--hooks",
  "continue", "--continue", "--session", "--list-sessions", "--list-models", "--mcp",
  "--eval", "--eval-version", "--eval-out", "--compare", "--tui",
];

describe("命令行帮助", () => {
  it("覆盖所有已实现的参数", () => {
    const missing = IMPLEMENTED_FLAGS.filter((flag) => !USAGE.includes(flag));
    expect(missing).toEqual([]);
  });

  it("包含版本号占位与两种运行模式", () => {
    expect(USAGE).toContain("minimal-pi-harness 0.1.0");
    expect(USAGE).toContain("交互模式");
    expect(USAGE).toContain("一次性模式");
  });

  it("零基础入口在参数列表之前出现", () => {
    expect(USAGE.indexOf("快速上手")).toBeLessThan(USAGE.indexOf("通用选项"));
  });

  it("明确写出密钥不从配置文件读取", () => {
    expect(USAGE).toContain("密钥只从环境变量读取");
  });

  it("列出交互模式斜杠命令", () => {
    for (const cmd of ["/help", "/exit", "/trace", "/metrics", "/sessions"]) {
      expect(USAGE).toContain(cmd);
    }
  });
});
