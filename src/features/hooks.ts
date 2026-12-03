import type { AgentEvent as PiEvent } from "@earendil-works/pi-agent-core";

/**
 * 可插拔的生命周期钩子（对应 Claude Code 的 PreToolUse / PostToolUse / Stop）。
 *
 * 与 Pi 原生钩子的关系：Pi 提供 beforeToolCall / afterToolCall / subscribe，
 * 本层把它们映射成命名事件，让策略代码按语义订阅，而不是直接耦合 SDK。
 */
export type HookName = "PreToolUse" | "PostToolUse" | "Stop";

export interface HookContext {
  toolName?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  isError?: boolean;
  reason?: string;
}

export type HookHandler = (ctx: HookContext) => void | Promise<void>;

interface HookRegistration {
  name: HookName;
  handler: HookHandler;
}

/** 记录钩子触发顺序，测试可据此断言生命周期。 */
export interface HookTrace {
  name: HookName;
  ctx: HookContext;
  at: number;
}

export class HookBus {
  private readonly registrations: HookRegistration[] = [];
  readonly trace: HookTrace[] = [];

  /** 注册一个钩子；返回注销函数。 */
  register(name: HookName, handler: HookHandler): () => void {
    const registration: HookRegistration = { name, handler };
    this.registrations.push(registration);
    return () => {
      const index = this.registrations.indexOf(registration);
      if (index >= 0) this.registrations.splice(index, 1);
    };
  }

  /** 按注册顺序触发，单个钩子抛错不影响其余钩子。 */
  async emit(name: HookName, ctx: HookContext = {}): Promise<void> {
    for (const registration of this.registrations) {
      if (registration.name !== name) continue;
      this.trace.push({ name, ctx, at: Date.now() });
      try {
        await registration.handler(ctx);
      } catch {
        // 策略钩子失败不得中断 Agent 循环。
      }
    }
  }

  /** 把 Pi 的 agent_end 事件映射成 Stop 钩子。 */
  async handlePiEvent(event: PiEvent): Promise<void> {
    if (event.type === "agent_end") await this.emit("Stop", {});
  }
}
