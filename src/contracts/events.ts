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
  /**
   * 全局事件 id，格式 `${runId}:${sequence}`。
   *
   * 确定性生成而非随机 UUID：重复投递的事件可按 id 去重，
   * 这是事件日志幂等消费的基础。
   */
  eventId: string;
  /** 所属会话 id；无会话（如一次性 --list-sessions）时为空串。 */
  sessionId: string;
  /** 所属 run 的 id，用于把事件归并到一次运行。 */
  runId: string;
  /** 单次 run 内单调递增，从 0 开始；不复用、不重排。 */
  sequence: number;
  /** 事件产生时刻（epoch 毫秒）。 */
  at: number;
  /**
   * 父事件 id，构成 run → turn → message/tool 四级链路。
   * run 级事件无父节点，值为 undefined。
   */
  parentEventId?: string;
}

/**
 * 生成确定性事件 id。
 *
 * @param runId    所属 run。
 * @param sequence run 内序号。
 * @returns 形如 `run-1:0` 的事件 id。
 */
export function makeEventId(runId: string, sequence: number): string {
  return `${runId}:${sequence}`;
}

/**
 * 按事件类型推导父事件。
 *
 * 规则：run 级事件无父；turn 事件挂 run_start；message/tool 挂当前 turn_start。
 * 纯函数——不读运行时状态，当前 turn 由调用方传入。
 *
 * @param type              事件类型。
 * @param runId             所属 run。
 * @param turnStartEventId  当前 turn 的事件 id；不在 turn 内时为 undefined。
 * @returns 父事件 id；run 级事件返回 undefined。
 */
export function resolveParentEventId(
  type: AgentEvent["type"],
  runId: string,
  turnStartEventId?: string,
): string | undefined {
  if (type === "run_start" || type === "run_end" || type === "notice" || type === "usage_reported") {
    return undefined;
  }
  if (type === "turn_start" || type === "turn_end") {
    return makeEventId(runId, 0); // run_start 的 sequence 恒为 0
  }
  return turnStartEventId;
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
  /**
   * 工具获得授权，但尚未执行。
   *
   * 与 tool_start / tool_end 分离：Approve 只代表"允许执行"，
   * 不代表工具已执行或执行成功。拒绝时不会发此事件。
   */
  | (EventBase & {
      type: "tool_approved";
      /** 所属轮次。 */
      turn: number;
      /** 调用 id，与后续 tool_start 配对。 */
      toolCallId: string;
      /** 工具名。 */
      name: string;
      /** 授权方式：一次性 / 本次批准并记住 / 此前已记住。 */
      mode: "once" | "always" | "remembered";
      /** 静态闸门给出的理由。 */
      reason: string;
    })
  /**
   * 工具被拒绝，未执行。
   *
   * 与 tool_end 分离：被拒的调用没有执行结果，
   * 不能伪装成"执行结束但失败"。
   */
  | (EventBase & {
      type: "tool_rejected";
      /** 所属轮次。 */
      turn: number;
      /** 调用 id。 */
      toolCallId: string;
      /** 工具名。 */
      name: string;
      /** 拒绝原因。 */
      reason: string;
      /** 拒绝来源：静态闸门或人工。 */
      source: "policy" | "human";
    })
  /**
   * 工具调用准备开始（Pi 发出 tool_execution_start）。
   *
   * 注意：这是"准备调用"而非"已获授权"或"已执行"。
   * 授权由 tool_approved 单独表示，可能在本事件之后到达。
   */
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
    ? Omit<Event, "runId" | "sequence" | "at" | "eventId" | "sessionId" | "parentEventId">
    : never
  : never;
