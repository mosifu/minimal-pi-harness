import type { TaggedError } from "./errors.js";
import type { Message, Usage } from "./messages.js";
import type { ToolResult } from "./tool.js";

/**
 * 产品级事件流。
 *
 * 这是 UI、会话落盘和测试唯一消费的契约。按嵌套关系分四级：
 *
 *   run     —— 一次用户输入及其触发的全部工作
 *   turn    —— 一次模型往返
 *   message —— 流式增量，然后是定稿消息
 *   tool    —— 单次工具调用的开始 / 结束
 *
 * 每个事件都带 `sequence`，在单次 run 内从 0 单调递增。正是这个字段让
 * append-only 持久化与回放具备幂等性：重复投递的事件按序号丢弃，序号出现缺口
 * 则说明丢过事件。
 *
 * `run_end` 是对 skill 中 run_completed / run_failed / run_cancelled 三事件的
 * 有意简化：`status` 判别同样的三种终态，消费方只 switch 一次，而不用订阅三种类型。
 */
export type RunStatus =
  /** 正常完成：模型给出了不再调用工具的最终回答。 */
  | "completed"
  /** 失败：附带 `error` 说明具体原因。 */
  | "failed"
  /** 调用方主动取消（预算超时归类为 failed）。 */
  | "aborted";

interface EventBase {
  /** 所属 run 的 id，用于把事件归并到一次运行。 */
  runId: string;
  /** 单次 run 内单调递增，从 0 开始；不复用、不重排。 */
  sequence: number;
  /** 事件产生时刻（epoch 毫秒）。 */
  at: number;
}

export type AgentEvent =
  /** 一次 run 开始。 */
  | (EventBase & { type: "run_start" })
  /** 一轮模型往返开始。 */
  | (EventBase & {
      type: "turn_start";
      /** 当前轮次，从 1 开始。 */
      turn: number;
    })
  /** 流式文本增量，消费者应立即渲染。 */
  | (EventBase & {
      type: "message_delta";
      /** 所属轮次。 */
      turn: number;
      /** 本次新增的文本。 */
      delta: string;
    })
  /** 一条消息定稿；落盘与 UI 的最终状态都以它为准。 */
  | (EventBase & {
      type: "message_end";
      /** 所属轮次。 */
      turn: number;
      /** 定稿消息（assistant 或 tool）。 */
      message: Message;
    })
  /** 单次工具调用开始。 */
  | (EventBase & {
      type: "tool_start";
      /** 所属轮次。 */
      turn: number;
      /** 调用 id，与 tool_end 配对。 */
      toolCallId: string;
      /** 工具名。 */
      name: string;
      /** 已解析的调用参数。 */
      args: Record<string, unknown>;
    })
  /** 单次工具调用结束（成功、失败或被拒绝都会发出）。 */
  | (EventBase & {
      type: "tool_end";
      /** 所属轮次。 */
      turn: number;
      /** 调用 id。 */
      toolCallId: string;
      /** 工具名。 */
      name: string;
      /** 工具结果。 */
      result: ToolResult;
      /** 执行耗时（毫秒）。 */
      durationMs: number;
    })
  /** 一轮结束，发生在该轮所有工具消息落盘之后。 */
  | (EventBase & {
      type: "turn_end";
      /** 结束的轮次。 */
      turn: number;
    })
  /** 值得落盘保存的运行期告警：一次重试，或一个被吞掉的策略异常。 */
  | (EventBase & {
      type: "notice";
      /** 告警级别；warn 表示可能影响结果。 */
      level: "info" | "warn";
      /** 可读说明。 */
      message: string;
    })
  /** 运行结束时的一次性成本上报。 */
  | (EventBase & {
      type: "usage_reported";
      /** 累计 token 用量（含所有重试尝试）。 */
      usage: Usage;
      /** 实际执行的工具调用数，不含被预算拒绝的调用。 */
      toolCalls: number;
      /** 整次 run 的墙钟耗时（毫秒）。 */
      durationMs: number;
      /** 使用的模型标识。 */
      model: string;
    })
  /** 终态事件，永远是本次 run 的最后一个事件。 */
  | (EventBase & {
      type: "run_end";
      /** 终态判别。 */
      status: RunStatus;
      /** 最后一条 assistant 文本，便于直接展示或写入标题。 */
      resultText: string;
      /** 失败原因；`status` 为 failed 时存在。 */
      error?: TaggedError;
    });

/**
 * 运行时补上身份、序号和时间之前的事件载荷。
 *
 * 这里用条件类型对联合成员逐个 `Omit`：普通的 `Omit<联合, K>` 会把联合塌缩成
 * 公共字段，导致每个成员失去自己的判别式与字段。
 */
export type AgentEventBody = AgentEvent extends infer Event
  ? Event extends AgentEvent
    ? Omit<Event, "runId" | "sequence" | "at">
    : never
  : never;
