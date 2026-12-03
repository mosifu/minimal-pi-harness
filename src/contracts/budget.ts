/**
 * 单次运行的预算。
 *
 * Runtime 在开始任何工作之前检查这些上限；Core 永不检查。这样“什么时候该停止花费”
 * 就是一个宿主层的决定，不会渗进循环本身的语义里。
 */
export interface RunBudget {
  /** 最大模型往返轮次。 */
  maxIterations: number;
  /** 单次 run 内允许执行的工具调用总数（被拒绝的调用不计数）。 */
  maxToolCalls: number;
  /** 可重试模型失败的最大额外尝试次数；只在“零输出”阶段生效。 */
  maxRetries: number;
  /** 整次 run 的墙钟上限（毫秒）；与调用方取消合流到同一个 signal。 */
  timeoutMs: number;
}

export const DEFAULT_BUDGET: RunBudget = {
  maxIterations: 32,
  maxToolCalls: 64,
  maxRetries: 2,
  timeoutMs: 600_000,
};
