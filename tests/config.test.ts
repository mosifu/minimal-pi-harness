import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, parseModelRef } from "../src/config/loader.js";

describe("模型配置", () => {
  let root: string;
  const savedModel = process.env.TINYCODE_MODEL;
  const savedMode = process.env.TINYCODE_PERMISSION_MODE;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-config-"));
    delete process.env.TINYCODE_MODEL;
    delete process.env.TINYCODE_PERMISSION_MODE;
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    if (savedModel === undefined) delete process.env.TINYCODE_MODEL;
    else process.env.TINYCODE_MODEL = savedModel;
    if (savedMode === undefined) delete process.env.TINYCODE_PERMISSION_MODE;
    else process.env.TINYCODE_PERMISSION_MODE = savedMode;
  });

  it("没有配置文件时返回空配置，不产生告警", () => {
    const loaded = loadConfig(root);
    expect(loaded.config).toEqual({});
    expect(loaded.warnings).toEqual([]);
  });

  it("读取项目配置", () => {
    fs.mkdirSync(path.join(root, ".tinycode"));
    fs.writeFileSync(
      path.join(root, ".tinycode", "config.json"),
      JSON.stringify({ provider: "openai", model: "gpt-4o-mini", maxOutputTokens: 4096 }),
    );
    const loaded = loadConfig(root);
    expect(loaded.config.provider).toBe("openai");
    expect(loaded.config.model).toBe("gpt-4o-mini");
    expect(loaded.config.maxOutputTokens).toBe(4096);
    expect(loaded.warnings).toEqual([]);
  });

  it("环境变量覆盖配置文件", () => {
    fs.mkdirSync(path.join(root, ".tinycode"));
    fs.writeFileSync(
      path.join(root, ".tinycode", "config.json"),
      JSON.stringify({ provider: "openai", model: "gpt-4o-mini" }),
    );
    process.env.TINYCODE_MODEL = "anthropic/claude-sonnet-4";
    process.env.TINYCODE_PERMISSION_MODE = "auto";
    const loaded = loadConfig(root);
    expect(loaded.config.provider).toBe("anthropic");
    expect(loaded.config.model).toBe("claude-sonnet-4");
    expect(loaded.config.permissionMode).toBe("auto");
  });

  it("检测到配置文件里的疑似密钥字段并告警", () => {
    fs.mkdirSync(path.join(root, ".tinycode"));
    fs.writeFileSync(
      path.join(root, ".tinycode", "config.json"),
      JSON.stringify({ provider: "openai", apiKey: "sk-should-not-be-here" }),
    );
    const loaded = loadConfig(root);
    expect(loaded.warnings.some((w) => w.includes("apiKey"))).toBe(true);
  });

  it("解析 provider/model 引用", () => {
    expect(parseModelRef("openai/gpt-4o-mini")).toEqual({ provider: "openai", model: "gpt-4o-mini" });
    expect(parseModelRef("gpt-4o-mini")).toEqual({ model: "gpt-4o-mini" });
  });
});
