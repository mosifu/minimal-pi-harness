import {
  Agent,
  type AgentEvent as PiEvent,
  type AgentMessage,
  type BeforeToolCallContext,
  type BeforeToolCallResult,
  type AfterToolCallContext,
  type AfterToolCallResult,
  type StreamFn,
} from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { uuidv7 } from "@earendil-works/pi-ai";
import {
  makeEventId,
  resolveParentEventId,
  type AgentEvent,
  type AgentEventBody,
  type RunStatus,
} from "../contracts/events.js";
import type { TaggedError } from "../contracts/errors.js";
import { PermissionManager } from "../permissions/manager.js";
import { HookBus } from "../features/hooks.js";
import { resolveApproval } from "../permissions/approval.js";
import { CheckpointStore } from "../features/checkpoint.js";
import { compactMessages, type CompactionResult, type Summarizer } from "../features/compaction.js";
import { mapPiEvent, type MapperState } from "./event-mapper.js";
import type { AgentTool as PiAgentTool } from "@earendil-works/pi-agent-core";

/** 向后兼容：事件映射的纯函数已移至 event-mapper.ts，此处重导出。 */
export { textDelta, modelFailure, messageText } from "./event-mapper.js";

/**
 * TinyCodeRuntime：把 Pi 的 Agent 循环接到 harness 策略上。
 *
 * 架构分界（这是本次重构的核心）：
 *   - **循环属于 Pi**：轮次、工具调用、终止判断、流解析都在 `Agent` 内部；
 *   - **策略属于我们**：权限、上下文、钩子、事件映射、会话记录都在下面五个槽位。
 *
 * 五个槽位：
 *   1. streamFn          —— 模型适配器（由 ModelRegistry 提供）
 *   2. transformContext  —— 上下文投影（保留最近消息，超限截断旧工具结果）
 *   3. beforeToolCall    —— 权限闸门 + PreToolUse + Checkpoint 快照
 *   4. afterToolCall     —— 结果加工 + PostToolUse
 *   5. subscribe         —— Pi 事件 → 产品级事件 + Stop 钩子
 */
export interface RuntimeOptions {
  projectRoot: string;
  systemPrompt: string;
  model: Model<any>;
  streamFn: StreamFn;
  tools: PiAgentTool[];
  permissions: PermissionManager;
  hooks: HookBus;
  checkpoints: CheckpointStore;
  /** 会话管理器；传入时定稿消息自动落盘。 */
  session?: import("../session/manager.js").SessionManager;
  /** 恢复的历史消息；构造时注入 Agent transcript。 */
  initialMessages?: AgentMessage[];
  hasHuman?: boolean;
  /** 人工审批回调；提供即表示有人工在场，ask 决策会转交它。 */
  approve?: import("../permissions/approval.js").Approver;
  keepRecentMessages?: number;
  /** 自动压缩的 token 阈值；不设则用 60_000。 */
  compactAboveTokens?: number;
  /**
   * LLM 摘要回调；不设则仍执行规则式压缩（占位摘要）。
   * 由 CLI 注入 models.completeSimple，runtime 不依赖具体模型层。
   */
  summarizer?: Summarizer;
  /** 压缩发生时的观察回调，供 CLI 输出 notice。 */
  onCompaction?: (result: CompactionResult) => void;
}

export interface RunOutcome {
  status: RunStatus;
  error?: TaggedError;
  eventCount: number;
}

export class TinyCodeRuntime {
  readonly agent: Agent;
  private sequence = 0;
  private status: RunStatus = "completed";
  private error?: TaggedError;
  private eventCount = 0;
  /** 当前 turn 的事件 id；用于给 message/tool 事件挂父节点。 */
  private currentTurnEventId?: string;
  /** run_end 是否已发出；abort 与正常路径可能同时到达，必须去重。 */
  private runEndEmitted = false;
  private subscribers: Array<(event: AgentEvent) => void> = [];
  /** 本次 run 的 token 累计；由 assistant 消息的 message_end 事件写入。 */
  private inputTokens = 0;
  private outputTokens = 0;
  /** provider 报告的缓存 token；undefined 表示未报告，不是 0。 */
  private cacheReadTokens: number | undefined;
  private cacheWriteTokens: number | undefined;
  /** 本次 run 实际执行的工具调用数。 */
  private toolCalls = 0;
  /** 本次 run 起始时刻，用于墙钟耗时。 */
  private startedAt = 0;
  /** 每次 prompt 唯一；确定性 eventId 依赖它避免跨 run 去重误杀。 */
  private currentRunId = "";

  constructor(private readonly options: RuntimeOptions) {
    this.agent = new Agent({
      streamFn: options.streamFn,
      initialState: {
        systemPrompt: options.systemPrompt,
        model: options.model,
        thinkingLevel: "minimal",
        tools: options.tools,
        ...(options.initialMessages && options.initialMessages.length > 0
          ? { messages: options.initialMessages }
          : {}),
      },
      transformContext: (messages) => this.transformContext(messages),
      beforeToolCall: (context) => this.beforeToolCall(context),
      afterToolCall: (context) => this.afterToolCall(context),
    });

    this.agent.subscribe((event) => {
      void options.hooks.handlePiEvent(event);
      // 只有定稿消息落盘；流式增量不是稳定边界。
      if (event.type === "message_end" && options.session) {
        options.session.record(event.message);
      }
      this.mapPiEvent(event);
    });
  }

  /** 记录模型返回的错误终态；由 message_end 事件写入。 */
  private modelError?: string;

  /** 产品级事件订阅；UI、会话落盘与测试都挂这里。 */
  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.subscribers.push(listener);
    return () => {
      const index = this.subscribers.indexOf(listener);
      if (index >= 0) this.subscribers.splice(index, 1);
    };
  }

  async prompt(text: string): Promise<RunOutcome> {
    this.status = "completed";
    this.error = undefined;
    this.eventCount = 0;
    this.sequence = 0;
    this.currentTurnEventId = undefined;
    this.runEndEmitted = false;
    // 每轮增量以空文本为基准；不清零会让第 2 轮起 delta 错位或整段丢失。
    this.lastAssistantText = "";
    this.modelError = undefined;
    this.inputTokens = 0;
    this.outputTokens = 0;
    this.cacheReadTokens = undefined;
    this.cacheWriteTokens = undefined;
    this.toolCalls = 0;
    this.startedAt = Date.now();
    this.currentRunId = uuidv7();
    this.emit({ type: "run_start" });

    try {
      await this.agent.prompt(text);
      await this.agent.waitForIdle();
    } catch (cause) {
      this.status = "failed";
      this.error = {
        code: "runtime_error",
        message: cause instanceof Error ? cause.message : String(cause),
        retryable: false,
      };
    }

    // 模型返回 error 终态但没有任何文本时，给出可行动的提示。
    if (this.lastAssistantText.length === 0) {
      const detail = this.modelError ? `原因：${this.modelError}` : "模型未返回文本，可能是空响应。";
      this.emit({
        type: "notice",
        level: "warn",
        message: `${detail} 请重试；若持续失败，检查 provider 额度或 --model 设置。`,
      });
    }

    this.emit({
      type: "usage_reported",
      usage: {
        inputTokens: this.inputTokens,
        outputTokens: this.outputTokens,
        ...(this.cacheReadTokens !== undefined ? { cacheReadTokens: this.cacheReadTokens } : {}),
        ...(this.cacheWriteTokens !== undefined ? { cacheWriteTokens: this.cacheWriteTokens } : {}),
      },
      toolCalls: this.toolCalls,
      durationMs: Date.now() - this.startedAt,
      model: this.options.model.id,
    });
    this.finishRun();
    return { status: this.status, error: this.error, eventCount: this.eventCount };
  }

  /**
   * 发出唯一的 run_end 终态。
   *
   * 正常完成与 abort 都会走这里；重复调用被忽略，
   * 避免事件日志里出现两个终态导致回放歧义。
   */
  private finishRun(): void {
    if (this.runEndEmitted) return;
    this.runEndEmitted = true;
    this.emit({
      type: "run_end",
      status: this.status,
      resultText: this.lastAssistantText,
      error: this.error,
    });
  }

  /**
   * 中止当前 run。
   *
   * 幂等：重复调用不重复发事件。Pi agent 的 abort 会触发 agent_end，
   * 但 finishRun 也可能在 prompt 返回时触发——去重保证只有一个终态。
   */
  abort(): void {
    if (this.status === "aborted") return;
    this.agent.abort();
    this.status = "aborted";
    this.error = undefined;
  }

  /**
   * 手动触发一次上下文压缩，供 `/compact` 调用。
   *
   * 与自动压缩共用同一个压缩器，但忽略 token 阈值——
   * 用户显式要求时必须压缩。失败降级为占位摘要，不抛错。
   *
   * @returns 是否实际发生压缩。
   */
  async compactNow(): Promise<boolean> {
    const messages = this.agent.state.messages;
    const summarizer = this.options.summarizer ?? (async () => {
      throw new Error("no summarizer configured");
    });
    const { messages: compacted, result } = await compactMessages(
      messages,
      { compactAboveTokens: 0, keepRecentMessages: this.options.keepRecentMessages },
      summarizer,
    );
    if (!result.compacted) return false;
    this.agent.state.messages = compacted;
    this.options.onCompaction?.(result);
    return true;
  }

  /**
   * 设置人工审批回调；REPL 启动后注入，复用同一个输入队列。
   *
   * @param approve 审批回调；传 undefined 关闭人工审批。
   */
  setApprover(approve?: import("../permissions/approval.js").Approver): void {
    this.options.approve = approve;
  }

  /** 当前 Agent 消息数；供 `/status` 显示。 */
  get messageCount(): number {
    return this.agent.state.messages.length;
  }

  /**
   * 切换后续轮次使用的模型。
   *
   * @param model 已解析的 Pi 模型对象。
   */
  setModel(model: Model<any>): void {
    this.agent.state.model = model;
  }

  private lastAssistantText = "";

  /** 槽位 2：投影上下文。超阈值时调用 LLM 摘要旧消息，失败降级为占位摘要。 */
  private async transformContext(messages: AgentMessage[]): Promise<AgentMessage[]> {
    const summarizer = this.options.summarizer ?? (async () => {
      throw new Error("no summarizer configured");
    });
    const { messages: projected, result } = await compactMessages(
      messages,
      {
        compactAboveTokens: this.options.compactAboveTokens,
        keepRecentMessages: this.options.keepRecentMessages,
      },
      summarizer,
    );
    if (result.compacted) this.options.onCompaction?.(result);
    return projected;
  }

  /** 槽位 3：权限闸门 + PreToolUse + 编辑前快照。 */
  private async beforeToolCall(context: BeforeToolCallContext): Promise<BeforeToolCallResult | undefined> {
    const name = context.toolCall.name;
    const args = (context.args ?? {}) as Record<string, unknown>;
    await this.options.hooks.emit("PreToolUse", { toolName: name, args });

    const hasHuman = Boolean(this.options.approve) || (this.options.hasHuman ?? false);
    const decision = this.options.permissions.check(name, args, hasHuman);
    let answer: import("../permissions/approval.js").ApprovalDecision | null | undefined;
    if (decision.action === "ask") {
      // 审批在工具执行前等待；回调缺失时 check 已返回 deny，不会走到这里。
      answer = await this.options.approve?.({
        toolCallId: context.toolCall.id,
        toolName: name,
        args,
        reason: decision.reason,
      });
    }
    const final = resolveApproval(decision.action, answer);
    if (final !== "allow") {
      // 被拒的调用没有执行结果——发独立事件，不伪造 tool_end。
      this.emit({
        type: "tool_rejected",
        turn: 0,
        toolCallId: context.toolCall.id,
        name,
        reason: final === "ask" ? decision.reason : "user rejected",
        source: decision.action === "deny" ? "policy" : "human",
      });
      return { block: true, reason: `Permission denied: ${final === "ask" ? decision.reason : "user rejected"}` };
    }
    // 只有经过人工/记忆闸门的调用才发授权事件；
    // 只读工具静态放行没有"授权"这一步，避免每次 read 都产生噪音。
    if (decision.action === "ask" || decision.reason === "remembered") {
      this.emit({
        type: "tool_approved",
        turn: 0,
        toolCallId: context.toolCall.id,
        name,
        mode: decision.reason === "remembered" ? "remembered" : answer === "always" ? "always" : "once",
        reason: decision.reason,
      });
    }
    if (answer === "always") this.options.permissions.remember(name);
    if (name === "edit" && typeof args.path === "string") {
      this.options.checkpoints.capture(context.toolCall.id, [args.path]);
    }
    return undefined;
  }

  /** 槽位 4：结果加工 + PostToolUse。 */
  private async afterToolCall(context: AfterToolCallContext): Promise<AfterToolCallResult | undefined> {
    const original = context.result.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    await this.options.hooks.emit("PostToolUse", {
      toolName: context.toolCall.name,
      result: original,
      isError: context.isError,
    });
    if (original.length <= 30_000) return undefined;
    const marker = `\n[… ${original.length - 24_000} characters truncated …]\n`;
    const clipped = original.slice(0, 12_000) + marker + original.slice(-12_000);
    return { content: [{ type: "text" as const, text: clipped }] };
  }

  /** 槽位 5：Pi 事件 → 产品级事件。原始 SDK 事件绝不外泄。 */
  private mapPiEvent(event: PiEvent): void {
    if (event.type === "agent_end") {
      // 只记录状态，不在这里发终态：prompt() 尾部统一发 run_end，
      // 保证 usage_reported / notice 都在终态之前（终态必须是最后一个事件）。
      return;
    }
    const mapperState: MapperState = {
      lastAssistantText: this.lastAssistantText,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      cacheReadTokens: this.cacheReadTokens,
      cacheWriteTokens: this.cacheWriteTokens,
      toolCalls: this.toolCalls,
      modelError: this.modelError,
      status: this.status,
    };
    const bodies = mapPiEvent(event, mapperState);
    // 把 mapper 的变更同步回 runtime 状态。
    this.lastAssistantText = mapperState.lastAssistantText;
    this.inputTokens = mapperState.inputTokens;
    this.outputTokens = mapperState.outputTokens;
    this.cacheReadTokens = mapperState.cacheReadTokens;
    this.cacheWriteTokens = mapperState.cacheWriteTokens;
    this.toolCalls = mapperState.toolCalls;
    this.modelError = mapperState.modelError;
    if (mapperState.status === "failed" && this.status !== "failed") {
      this.status = "failed";
      const detail = mapperState.modelError ?? "provider error";
      this.error = { code: "runtime_error", message: detail, retryable: true };
    }
    for (const body of bodies) this.emit(body);
  }

  private emit(body: AgentEventBody): void {
    const runId = this.currentRunId;
    const sequence = this.sequence++;
    const eventId = makeEventId(runId, sequence);
    const event = {
      ...body,
      eventId,
      sessionId: this.options.session?.id ?? "",
      runId,
      sequence,
      at: Date.now(),
      parentEventId: resolveParentEventId(body.type, runId, this.currentTurnEventId),
    } as AgentEvent;
    // turn_start 自身即成为后续 message/tool 的父节点；turn_end 后清空。
    if (body.type === "turn_start") this.currentTurnEventId = eventId;
    if (body.type === "turn_end") this.currentTurnEventId = undefined;
    this.eventCount += 1;
    // 事件落盘与订阅者平行；落盘失败由 SessionManager 吞掉，不影响 UI。
    this.options.session?.recordEvent(event);
    for (const listener of this.subscribers) {
      try {
        listener(event);
      } catch {
        // 订阅方失败不影响循环。
      }
    }
  }
}
