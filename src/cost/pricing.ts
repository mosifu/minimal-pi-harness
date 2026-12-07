/**
 * 模型定价与单次费用计算。
 *
 * 数据源：用户提供的阿里云百炼 DeepSeek-V4.1-Flash-1017 价格页截图（2026-12-07）。
 * 单位：元 / 百万 token。闲时为东八区 22:00–次日 08:00，其余为忙时。
 *
 * 设计约束：价格是外部事实，不写死在逻辑里——集中在 PRICING 表，
 * 便于后续接入其他模型或用户覆盖。
 */

/** 单一价格档：输入 / 输出 / 缓存命中，单位元每百万 token。 */
export interface PriceTier {
  /** 普通输入单价。 */
  input: number;
  /** 输出单价。 */
  output: number;
  /** 命中缓存的输入单价。 */
  cacheRead: number;
}

/** 一个模型的闲忙两档价格。 */
export interface ModelPricing {
  /** 模型标识，与 usage_reported.model 对应。 */
  modelId: string;
  /** 闲时档（东八区 22:00–08:00）。 */
  idle: PriceTier;
  /** 忙时档（其余时段）。 */
  busy: PriceTier;
}

/** 已录入的定价表。键为模型 id 的包含匹配片段。 */
export const PRICING: readonly ModelPricing[] = [
  {
    modelId: "deepseek-v4.1-flash-1017",
    idle: { input: 1, output: 4, cacheRead: 0.02 },
    busy: { input: 2, output: 8, cacheRead: 0.04 },
  },
] as const;

/** 东八区闲时起始小时（含）。 */
const IDLE_START_HOUR = 22;
/** 东八区闲时结束小时（不含）。 */
const IDLE_END_HOUR = 8;

/**
 * 判断给定时刻是否处于闲时。
 *
 * 用 UTC 毫秒换算东八区（UTC+8），不依赖本机时区——
 * 同一事件在不同时区的机器上应得出相同计费结论。
 *
 * @param at epoch 毫秒。
 * @returns true 表示闲时。
 */
export function isIdleTime(at: number): boolean {
  const hour = new Date(at + 8 * 60 * 60 * 1000).getUTCHours();
  return hour >= IDLE_START_HOUR || hour < IDLE_END_HOUR;
}

/**
 * 按模型 id 查找定价。
 *
 * 匹配规则：精确相等，或模型 id 包含定价表里的键（兼容带 provider 前缀的写法）。
 *
 * @param modelId 模型标识。
 * @returns 定价；未录入时返回 undefined。
 */
export function findPricing(modelId: string): ModelPricing | undefined {
  return PRICING.find((p) => modelId === p.modelId || modelId.includes(p.modelId));
}

/** 单次费用明细，单位元。 */
export interface CostBreakdown {
  /**
   * Provider 报告的输入 token 数（不含缓存命中）。
   *
   * SDK 语义：totalTokens = input + output + cacheRead + cacheWrite，
   * 四项并列，input 不含 cacheRead。383 条真实 usage 样本验证。
   */
  inputTokens: number;
  /** 计入普通输入计费的 token 数（等于 inputTokens；缓存写入单独计价）。 */
  billableInputTokens: number;
  /** 输出 token 数。 */
  outputTokens: number;
  /** 缓存命中 token 数；provider 未报告时为 0。 */
  cacheReadTokens: number;
  /** 缓存写入 token 数；按普通输入价计，provider 未报告时为 0。 */
  cacheWriteTokens: number;
  /** 命中时段。 */
  tier: "idle" | "busy";
  /** 采用的价格档。 */
  price: PriceTier;
  /** 输入费用。 */
  inputCost: number;
  /** 输出费用。 */
  outputCost: number;
  /** 缓存命中费用。 */
  cacheReadCost: number;
  /** 缓存写入费用（按普通输入价）。 */
  cacheWriteCost: number;
  /** 合计费用。 */
  totalCost: number;
  /** 未录入定价时为 true，此时 totalCost 为 0 且不应被视为真实费用。 */
  unpriced: boolean;
}

/** 计算费用所需的 token 输入。 */
export interface TokenUsageForCost {
  /** provider 报告的输入 token 数（不含缓存命中，与 SDK 的 usage.input 同义）。 */
  inputTokens: number;
  /** 输出 token 数。 */
  outputTokens: number;
  /** 命中缓存的输入 token；undefined 表示 provider 未报告。 */
  cacheReadTokens?: number;
  /** 写入缓存的输入 token；undefined 表示 provider 未报告。 */
  cacheWriteTokens?: number;
}

/** 四舍五入到 6 位小数，避免浮点误差在累计时放大。 */
function money(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * 计算单次 run 的费用。
 *
 * 口径（BUG-R5-001 修复，383 条真实 usage 样本验证）：
 * - SDK 的 totalTokens = input + output + cacheRead + cacheWrite，四项并列；
 *   `input` **不含** cacheRead，故普通输入计费 token = input，绝不减去 cacheRead；
 * - cacheRead 按缓存命中单价单独计价；
 * - cacheWrite 按普通输入价单独计价（价格页未单列缓存写入价，取保守值不低估），
 *   但不并入 billableInputTokens，避免输入 token 统计失真；
 * - provider 未报告缓存字段时按 0 处理，不猜测；
 * - 未录入定价的模型返回 totalCost=0 且 unpriced=true，调用方必须如实展示"未定价"。
 *
 * @param modelId 模型标识。
 * @param usage   token 用量。
 * @param at      请求时刻（epoch 毫秒），用于判闲忙。
 * @returns 费用明细。
 */
export function calculateCost(
  modelId: string,
  usage: TokenUsageForCost,
  at: number,
): CostBreakdown {
  const pricing = findPricing(modelId);
  const tier = isIdleTime(at) ? "idle" : "busy";
  const input = Math.max(0, usage.inputTokens);
  const cacheRead = Math.max(0, usage.cacheReadTokens ?? 0);
  const cacheWrite = Math.max(0, usage.cacheWriteTokens ?? 0);
  const billableInput = input;
  const output = Math.max(0, usage.outputTokens);

  if (!pricing) {
    return {
      inputTokens: input,
      billableInputTokens: billableInput,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      tier,
      price: { input: 0, output: 0, cacheRead: 0 },
      inputCost: 0,
      outputCost: 0,
      cacheReadCost: 0,
      cacheWriteCost: 0,
      totalCost: 0,
      unpriced: true,
    };
  }

  const price = pricing[tier];
  const inputCost = money((billableInput / 1e6) * price.input);
  const outputCost = money((output / 1e6) * price.output);
  const cacheReadCost = money((cacheRead / 1e6) * price.cacheRead);
  // 价格页未单列缓存写入价；按普通输入价计，取保守值避免低估。
  const cacheWriteCost = money((cacheWrite / 1e6) * price.input);
  return {
    inputTokens: input,
    billableInputTokens: billableInput,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    tier,
    price,
    inputCost,
    outputCost,
    cacheReadCost,
    cacheWriteCost,
    totalCost: money(inputCost + outputCost + cacheReadCost + cacheWriteCost),
    unpriced: false,
  };
}

/** 格式化费用为固定 6 位小数字符串，便于台账对齐。 */
export function formatCost(value: number): string {
  return value.toFixed(6);
}
