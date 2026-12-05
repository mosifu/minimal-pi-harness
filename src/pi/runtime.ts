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
import type { AgentEvent, AgentEventBody, RunStatus } from "../contracts/events.js";
import type { TaggedError } from "../contracts/errors.js";
import { PermissionManager } from "../permissions/manager.js";
import { HookBus } from "../features/hooks.js";
import { CheckpointStore } from "../features/checkpoint.js";
import { compactMessages, type CompactionResult, type Summarizer } from "../features/compaction.js";
import type { AgentTool as PiAgentTool } from "@earendil-works/pi-agent-core";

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
  private subscribers: Array<(event: AgentEvent) => void> = [];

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
    // 每轮增量以空文本为基准；不清零会让第 2 轮起 delta 错位或整段丢失。
    this.lastAssistantText = "";
    this.modelError = undefined;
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
      usage: { inputTokens: 0, outputTokens: 0 },
      toolCalls: 0,
      durationMs: 0,
      model: this.options.model.id,
    });
    this.emit({
      type: "run_end",
      status: this.status,
      resultText: this.lastAssistantText,
      error: this.error,
    });
    return { status: this.status, error: this.error, eventCount: this.eventCount };
  }

  abort(): void {
    this.agent.abort();
    this.status = "aborted";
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

    const decision = this.options.permissions.check(name, args, this.options.hasHuman ?? false);
    if (decision.action === "deny") {
      return { block: true, reason: `Permission denied: ${decision.reason}` };
    }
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
    switch (event.type) {
      case "turn_start":
        this.emit({ type: "turn_start", turn: 0 });
        break;
      case "message_start":
        // 一条新 assistant 消息开始：增量基准归零。
        // 不清零会让第 2 轮文本比第 1 轮短时 slice 出空串，回答整段消失。
        this.lastAssistantText = "";
        break;
      case "message_update": {
        const text = messageText(event.message);
        if (text && text !== this.lastAssistantText) {
          // 同一条消息：Pi 每次带累积文本，新文本以旧文本为前缀时只发增量。
          // 不是前缀说明换了消息（message_start 未到达时兜底），整段发出。
          const delta = textDelta(this.lastAssistantText, text);
          if (delta.length > 0) {
            this.emit({ type: "message_delta", turn: 0, delta });
            this.lastAssistantText = text;
          }
        }
        break;
      }
      case "message_end": {
        // 兜底：只在 assistant 消息上补发遗漏文本。
        // 关键：toolResult 消息也有 text 块，不能当作模型回答发出来。
        if ((event.message as { role?: string }).role !== "assistant") break;
        // 捕获模型返回的错误终态，让最终状态与 notice 都能说明真正原因。
        const failure = modelFailure(event.message);
        if (failure) {
          this.modelError = failure;
          this.status = "failed";
          this.error = { code: "runtime_error", message: failure, retryable: true };
        }
        const text = messageText(event.message);
        if (text && text !== this.lastAssistantText) {
          const delta = textDelta(this.lastAssistantText, text);
          if (delta.length > 0) {
            this.emit({ type: "message_delta", turn: 0, delta });
            this.lastAssistantText = text;
          }
        }
        this.emit({ type: "message_end", turn: 0, message: event.message as never });
        break;
      }
      case "tool_execution_start":
        this.emit({
          type: "tool_start",
          turn: 0,
          toolCallId: event.toolCallId,
          name: event.toolName,
          args: (event.args ?? {}) as Record<string, unknown>,
        });
        break;
      case "tool_execution_end": {
        const content = Array.isArray(event.result?.content)
          ? event.result.content.map((p: any) => (p.type === "text" ? p.text : "")).join("\n")
          : String(event.result?.content ?? "");
        this.emit({
          type: "tool_end",
          turn: 0,
          toolCallId: event.toolCallId,
          name: event.toolName,
          result: { content: content || "(no output)", isError: event.isError },
          durationMs: 0,
        });
        break;
      }
      case "turn_end":
        this.emit({ type: "turn_end", turn: 0 });
        break;
      case "agent_end":
        if (this.status === "aborted") {
          this.emit({ type: "run_end", status: "aborted", resultText: this.lastAssistantText, error: undefined });
        }
        break;
      default:
        break;
    }
  }

  private emit(body: AgentEventBody): void {
    const event = { ...body, runId: "pi-run", sequence: this.sequence++, at: Date.now() } as AgentEvent;
    this.eventCount += 1;
    for (const listener of this.subscribers) {
      try {
        listener(event);
      } catch {
        // 订阅方失败不影响循环。
      }
    }
  }
}

/**
 * 从累积文本中算出本次增量。
 *
 * @param previous 上一条 message_update 的累积文本。
 * @param current  本次 message_update 的累积文本。
 * @returns 需要 emit 的增量；空串表示没有新内容。
 *
 * 边界：新消息若不以旧文本为前缀（例如上一轮更长），整段返回而不是 slice 出空串。
 */
export function textDelta(previous: string, current: string): string {
  if (!current || current === previous) return "";
  return current.startsWith(previous) ? current.slice(previous.length) : current;
}

/**
 * 从 assistant 消息中提取错误终态的原因。
 *
 * @returns 错误说明；正常消息返回 undefined。
 */
export function modelFailure(message: AgentMessage): string | undefined {
  if ((message as { stopReason?: string }).stopReason !== "error") return undefined;
  const detail = (message as { errorMessage?: string }).errorMessage;
  return detail && detail.length > 0 ? detail : "provider error";
}

/** 从 AgentMessage 中取出全部文本片段；非文本块（thinking / toolCall）忽略。 */
export function messageText(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: string; text: string } =>
      Boolean(part && typeof part === "object" && (part as { type?: string }).type === "text"),
    )
    .map((part) => part.text)
    .join("");
}
