import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * 回归测试：项目身份一致性。
 * 背景：BUG-001——项目改名为 minimal-pi-harness 后，package.json 仍残留 tinycode。
 * 本测试锁住元数据身份，防止文档/README 与包元数据再次漂移。
 */
describe("项目元数据身份", () => {
  const root = path.resolve(process.cwd());
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));

  it("package.json name 为 minimal-pi-harness", () => {
    expect(pkg.name).toBe("minimal-pi-harness");
  });

  it("package-lock.json 与 package.json 的 name 一致", () => {
    expect(lock.name).toBe(pkg.name);
    expect(lock.packages[""].name).toBe(pkg.name);
  });

  it("bin 名不带旧 tinycode 前缀且指向 CLI 入口", () => {
    expect(pkg.bin).toHaveProperty("minipi");
    expect(pkg.bin.minipi).toBe("./dist/cli/index.js");
    expect(Object.keys(pkg.bin)).not.toContain("tinycode");
  });

  it("description 反映 Pi SDK 策略层定位", () => {
    expect(pkg.description).toContain("Pi SDK");
    expect(pkg.description).toContain("policy-layer");
  });
});
