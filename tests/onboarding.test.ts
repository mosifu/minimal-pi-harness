import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ONBOARDING_VERSION,
  loadOnboarding,
  markOnboardingSeen,
  needsOnboarding,
  onboardingText,
} from "../src/onboarding.js";

describe("首次启动引导", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "minipi-onboard-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("新用户未看过引导", () => {
    expect(needsOnboarding(loadOnboarding(dir))).toBe(true);
  });

  it("标记后不再展示", () => {
    markOnboardingSeen(dir, 12345);
    const state = loadOnboarding(dir);
    expect(state.seen).toBe(true);
    expect(state.version).toBe(ONBOARDING_VERSION);
    expect(state.seenAt).toBe(12345);
    expect(needsOnboarding(state)).toBe(false);
  });

  it("坏 JSON 视为未看过，不让启动受阻", () => {
    fs.writeFileSync(path.join(dir, "onboarding.json"), "{broken", "utf8");
    expect(needsOnboarding(loadOnboarding(dir))).toBe(true);
  });

  it("旧版本引导在新版本发布后重新展示", () => {
    fs.writeFileSync(
      path.join(dir, "onboarding.json"),
      JSON.stringify({ version: ONBOARDING_VERSION - 1, seen: true }),
      "utf8",
    );
    expect(needsOnboarding(loadOnboarding(dir))).toBe(true);
  });

  it("引导文本包含三件事：任务示例、帮助命令、退出方式", () => {
    const text = onboardingText("dashscope/test-model");
    expect(text).toContain("dashscope/test-model");
    expect(text).toContain("帮我找出所有 TODO");
    expect(text).toContain("/help");
    expect(text).toContain("/cost");
    expect(text).toContain("Ctrl+D");
    expect(text).toContain("/exit");
    expect(text).toContain("征求你的同意");
  });
});
