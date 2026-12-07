import { describe, expect, it } from "vitest";
import {
  calculateCost,
  findPricing,
  formatCost,
  isIdleTime,
} from "../src/cost/pricing.js";

/** 东八区指定时刻转 epoch 毫秒。 */
const beijing = (hour: number, minute = 0): number =>
  Date.UTC(2026, 11, 7, hour - 8, minute);

describe("闲忙时段判断", () => {
  it("22:00 进入闲时，次日 08:00 转忙时", () => {
    expect(isIdleTime(beijing(21, 59))).toBe(false);
    expect(isIdleTime(beijing(22, 0))).toBe(true);
    expect(isIdleTime(beijing(23, 30))).toBe(true);
    expect(isIdleTime(beijing(0, 0))).toBe(true);
    expect(isIdleTime(beijing(7, 59))).toBe(true);
    expect(isIdleTime(beijing(8, 0))).toBe(false);
    expect(isIdleTime(beijing(12, 0))).toBe(false);
  });

  it("与本机时区无关：同一 epoch 恒得同一结论", () => {
    const t = beijing(23, 0);
    expect(isIdleTime(t)).toBe(true);
    expect(isIdleTime(t)).toBe(true);
  });
});

describe("定价查找", () => {
  it("支持精确 id 与带前缀的 id", () => {
    expect(findPricing("deepseek-v4.1-flash-1017")?.idle.input).toBe(1);
    expect(findPricing("dashscope/deepseek-v4.1-flash-1017")?.busy.output).toBe(8);
  });

  it("未录入模型返回 undefined", () => {
    expect(findPricing("gpt-4o")).toBeUndefined();
  });
});

describe("费用计算", () => {
  const model = "deepseek-v4.1-flash-1017";

  it("闲时：100 万输入 + 10 万输出 = 1 + 0.4 元", () => {
    const c = calculateCost(model, { inputTokens: 1_000_000, outputTokens: 100_000 }, beijing(23));
    expect(c.tier).toBe("idle");
    expect(c.inputCost).toBe(1);
    expect(c.outputCost).toBe(0.4);
    expect(c.totalCost).toBe(1.4);
    expect(c.unpriced).toBe(false);
  });

  it("忙时单价为闲时两倍", () => {
    const c = calculateCost(model, { inputTokens: 1_000_000, outputTokens: 100_000 }, beijing(12));
    expect(c.tier).toBe("busy");
    expect(c.inputCost).toBe(2);
    expect(c.outputCost).toBe(0.8);
    expect(c.totalCost).toBe(2.8);
  });

  it("BUG-R5-001 回归：cacheRead 与 input 并列，不得从 input 扣除", () => {
    const c = calculateCost(model, {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 400_000,
    }, beijing(23));
    // SDK: totalTokens = input + output + cacheRead + cacheWrite（383 样本验证）
    expect(c.inputTokens).toBe(1_000_000);
    expect(c.billableInputTokens).toBe(1_000_000);
    expect(c.inputCost).toBe(1);
    expect(c.cacheReadCost).toBeCloseTo(0.008, 6);
    expect(c.totalCost).toBeCloseTo(1.008, 6);
  });

  it("BUG-R5-001 回归：cacheRead 大于 input 时输入费用不为 0", () => {
    // 真实场景：缓存 token 常多于当前请求的新输入 token。
    const c = calculateCost(model, {
      inputTokens: 545,
      outputTokens: 65,
      cacheReadTokens: 1536,
    }, beijing(23));
    expect(c.billableInputTokens).toBe(545);
    expect(c.inputCost).toBeCloseTo(0.000545, 6);
    expect(c.cacheReadCost).toBeCloseTo(0.00003072, 6);
    expect(c.outputCost).toBeCloseTo(0.00026, 6);
  });

  it("缓存写入单独计价，不并入输入 token 统计", () => {
    const c = calculateCost(model, {
      inputTokens: 1_000,
      outputTokens: 0,
      cacheWriteTokens: 1_000,
    }, beijing(23));
    expect(c.billableInputTokens).toBe(1_000); // 不并入 cacheWrite
    expect(c.inputCost).toBe(0.001);
    expect(c.cacheWriteCost).toBe(0.001);
    expect(c.totalCost).toBe(0.002);
  });

  it("provider 未报告缓存时全部按普通输入计", () => {
    const c = calculateCost(model, { inputTokens: 1_000, outputTokens: 0 }, beijing(23));
    expect(c.cacheReadTokens).toBe(0);
    expect(c.billableInputTokens).toBe(1_000);
  });

  it("未定价模型返回 unpriced，费用为 0", () => {
    const c = calculateCost("gpt-4o", { inputTokens: 1_000_000, outputTokens: 1_000_000 }, beijing(23));
    expect(c.unpriced).toBe(true);
    expect(c.totalCost).toBe(0);
  });

  it("负数 token 被夹到 0，不产生负费用", () => {
    const c = calculateCost(model, { inputTokens: -5, outputTokens: -3 }, beijing(23));
    expect(c.totalCost).toBe(0);
  });

  it("格式化固定 6 位", () => {
    expect(formatCost(1.4)).toBe("1.400000");
  });
});
