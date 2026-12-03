/**
 * 失败类别的封闭集合。
 *
 * 每个成员对应一条可判定的失败路径；调用方按 `code` 分支，绝不解析 message。
 */
export type ErrorCode =
  /** 鉴权失败：密钥缺失、无效或无访问权限。 */
  | "auth"
  /** 被限流：通常是 429，可退避后重试。 */
  | "rate_limited"
  /** 单次模型请求超时（区别于整次 run 的 budget_timeout）。 */
  | "timeout"
  /** provider 暂时不可用：5xx、连接中断。 */
  | "provider_unavailable"
  /** 上下文超出模型窗口，需要压缩或裁剪。 */
  | "context_overflow"
  /** 模型请求了不存在或参数非法的工具。 */
  | "invalid_tool"
  /** 迭代轮次用尽。 */
  | "budget_iterations"
  /** 工具调用总数用尽。 */
  | "budget_tools"
  /** 整次 run 的墙钟时间用尽。 */
  | "budget_timeout"
  /** 一轮既无文本也无工具调用，判定为空转。 */
  | "no_progress"
  /** 调用方主动取消。 */
  | "aborted"
  /** 兜底：适配器违约或未知异常。 */
  | "runtime_error";

export interface TaggedError {
  /** 失败类别，用于分支与重试决策。 */
  code: ErrorCode;
  /** 可读说明；写入 trace，工具失败时还会回传给模型。 */
  message: string;
  /** 是否可重试；由适配器判断，循环只读不推断。 */
  retryable: boolean;
}

const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "rate_limited",
  "timeout",
  "provider_unavailable",
]);

/**
 * 构造规范化的错误对象。
 *
 * @param code      失败类别，取自 `ErrorCode`；调用方只按它分支，不看 message。
 * @param message   可读细节。写入 trace；工具失败时还会回传给模型。
 * @param retryable 三类瞬时故障默认 true；适配器有非标准判断时可显式覆盖。
 * @returns 可安全持久化到事件里的普通对象（不含堆栈，不含 provider 原始载荷）。
 */
export function taggedError(
  code: ErrorCode,
  message: string,
  retryable: boolean = RETRYABLE.has(code),
): TaggedError {
  return { code, message, retryable };
}

/**
 * 工具实现内部抛出的失败。
 *
 * 循环会捕获它并转换成 `isError` 的工具结果，让模型看到的是一句可行动的说明，
 * 而不是堆栈。`code` 用于让 UI 区分“参数写错（模型的责任）”与 I/O 故障。
 */
export class ToolError extends Error {
  constructor(
    message: string,
    /** 工具层失败类别：参数错误、越界、找不到目标、I/O 故障。 */
    readonly code: "invalid_args" | "outside_workspace" | "not_found" | "io_error" = "io_error",
  ) {
    super(message);
    this.name = "ToolError";
  }
}
