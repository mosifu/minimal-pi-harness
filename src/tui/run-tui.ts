import React from "react";
import { render } from "ink";
import type { AgentEvent } from "../contracts/events.js";
import { executeSlashCommand, type SlashDeps } from "../cli/slash.js";
import { messageText } from "../cli/history.js";
import type { ApprovalDecision, ApprovalRequest } from "../permissions/approval.js";
import type { TinyCodeRuntime } from "../pi/runtime.js";
import { App, type DisplayLine } from "./App.js";

/** TUI 装配依赖：与 CLI 共用 runtime 与 slash，不重复实现业务逻辑。 */
export interface TuiDeps {
  runtime: TinyCodeRuntime;
  slash: SlashDeps;
  model: string;
  mode: string;
  /** Shift+Tab 切换模式时同步到权限系统；未提供则模式只作为展示。 */
  setMode?: (mode: "ask" | "auto" | "plan") => void;
  initialMessages: readonly import("@earendil-works/pi-agent-core").AgentMessage[];
  /** 请求退出：由 runTui unmount Ink 后调用，CLI 负责 MCP shutdown。 */
  onExit: () => void;
  /** 事件落盘副作用（费用台账等）；与 REPL 共用同一条账务链路。 */
  onEventPersist?: (event: AgentEvent) => void;
  /**
   * Ink 输入输出流；生产环境省略（用真实终端），测试时注入伪 TTY 流。
   * 这是可测性注入点，不改变生产行为。
   */
  streams?: {
    stdout?: NodeJS.WritableStream;
    stdin?: NodeJS.ReadableStream;
    stderr?: NodeJS.WritableStream;
  };
}

/**
 * 把历史消息转成展示行。
 *
 * 与 CLI 的 renderHistory 不同：这里不产生"没有可展示文本"的提示——
 * 新会话本来就没有历史，提示只会在 TUI 里反复刷屏。
 *
 * @param messages 会话历史。
 * @returns 展示行；无内容时返回空数组。
 */
export function historyLines(
  messages: readonly import("@earendil-works/pi-agent-core").AgentMessage[],
): DisplayLine[] {
  return messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m, i) => ({
      id: `history-${i}`,
      speaker: m.role === "user" ? "you" : "assistant",
      text: messageText(m),
    }))
    .filter((line) => line.text.length > 0);
}

/**
 * 把产品级事件转成展示行；返回 null 表示不展示。
 *
 * 纯函数：把"事件 → 文本"规则与 React 生命周期解耦，便于确定性测试。
 *
 * @param event 产品级事件。
 * @param seq   递增序号，用于生成唯一 id。
 * @returns 展示行或 null。
 */
export function eventToLine(event: AgentEvent, seq: number): DisplayLine | null {
  switch (event.type) {
    case "message_delta":
      return { id: `delta-${seq}`, speaker: "assistant", text: event.delta };
    case "tool_start":
      return { id: event.eventId, speaker: "tool", text: `$ ${event.name} ${JSON.stringify(event.args)}` };
    case "tool_approved":
      return { id: event.eventId, speaker: "gate", text: `approved(${event.mode}) ${event.name}` };
    case "tool_rejected":
      return { id: event.eventId, speaker: "gate", text: `rejected(${event.source}) ${event.name}: ${event.reason}`, isError: true };
    case "tool_end":
      return { id: event.eventId, speaker: "tool", text: `${event.result.isError ? "✗" : "✓"} ${event.result.content.split("\n")[0] ?? ""}`, isError: event.result.isError };
    case "notice":
      return { id: event.eventId, speaker: "notice", text: event.message, isError: event.level === "warn" };
    case "run_end":
      return { id: event.eventId, speaker: "system", text: `[${event.status}]` };
    default:
      return null;
  }
}

/**
 * 构造退出处理器。
 *
 * 必须先 unmount Ink，再通知宿主——否则 `waitUntilExit()` 永不 resolve，
 * 表现为用户输入 `/exit` 后界面仍在接受输入（实测缺陷）。
 *
 * @param unmount 卸载 Ink 实例的函数。
 * @param onExit  宿主退出回调（MCP shutdown 等）。
 * @param markUnmounted 标记已卸载的回调。
 * @returns 退出处理函数。
 */
export function createExitHandler(
  unmount: () => void,
  onExit: () => void,
  markUnmounted: () => void,
): () => void {
  return () => {
    markUnmounted();
    unmount();
    onExit();
  };
}

/**
 * 启动全屏 TUI。
 *
 * 关键设计：订阅与展示状态全部在 React 外部由本函数持有，App 是纯受控组件。
 * 避免 Ink/React 重渲染时 useEffect 重复执行导致历史行被重复 push
 * （实测新会话出现 40 行"没有可展示文本"提示）。
 *
 * Flow: runtime 事件 → 合并 delta / 落盘 → rerender App → 用户操作 → prompt。
 *
 * @param deps 装配依赖。
 */
export async function runTui(deps: TuiDeps): Promise<void> {
  let lines = historyLines(deps.initialMessages);
  let seq = 0;
  let pendingApproval: ApprovalRequest | undefined;
  let resolveApproval: ((d: ApprovalDecision) => void) | undefined;
  let unmounted = false;
  const instanceRef: { current: ReturnType<typeof render> | undefined } = { current: undefined };

  /** 重新渲染：props 全部由外部状态生成，App 不持有业务数据。 */
  const rerender = (): void => {
    if (unmounted || !instanceRef.current) return;
    instanceRef.current.rerender(React.createElement(App, makeProps()));
  };

  // 审批桥接：runtime 等待 Promise，React 状态提供答复按钮。
  deps.runtime.setApprover((request: ApprovalRequest): Promise<ApprovalDecision> =>
    new Promise((resolve) => {
      pendingApproval = request;
      resolveApproval = resolve;
      rerender();
    }));

  /** 纯副作用：费用落盘，与 REPL 走同一函数。 */
  const persist = (event: AgentEvent): void => {
    try {
      deps.onEventPersist?.(event);
    } catch {
      // 账务失败不影响循环，与 CLI render 的容错策略一致。
    }
  };

  // 单一订阅点：事件只在这里进入展示层。
  deps.runtime.subscribe((event) => {
    persist(event);
    if (event.type === "message_delta") {
      const last = lines[lines.length - 1];
      if (last?.speaker === "assistant") {
        lines = [...lines.slice(0, -1), { ...last, text: last.text + event.delta }];
      } else {
        const line = eventToLine(event, seq++);
        if (line) lines = [...lines, line].slice(-500);
      }
    } else {
      const line = eventToLine(event, seq++);
      if (line) lines = [...lines, line].slice(-500);
    }
    // 每次事件都重绘：状态栏费用在 usage_reported 后自动刷新。
    rerender();
  });

  let currentMode = deps.mode;
  const makeProps = () => ({
    lines,
    model: deps.model,
    mode: currentMode,
    onModeChange: (mode: "ask" | "auto" | "plan") => {
      currentMode = mode;
      deps.setMode?.(mode);
      rerender();
    },
    approval: pendingApproval,
    getCost: () => deps.slash.costSummary(),
    onSubmit: async (text: string) => {
      // 用户输入由外部回显，App 保持纯受控。
      lines = [...lines, { id: `user-${seq++}`, speaker: "you", text }].slice(-500);
      rerender();
      await deps.runtime.prompt(text);
    },
    onCommand: async (text: string): Promise<void> => {
      lines = [...lines, { id: `user-${seq++}`, speaker: "you", text }].slice(-500);
      const out = await executeSlashCommand(text, {
        ...deps.slash,
        requestExit: createExitHandler(
          () => instanceRef.current?.unmount(),
          deps.onExit,
          () => { unmounted = true; },
        ),
      });
      lines = [...lines, ...out.map((line, i) => ({
        id: `cmd-${seq++}-${i}`, speaker: "system", text: line,
      }))].slice(-500);
      rerender();
    },
    onApproval: (answer: "y" | "l" | "n") => {
      resolveApproval?.(answer === "y" ? "once" : answer === "l" ? "always" : "reject");
      resolveApproval = undefined;
      pendingApproval = undefined;
      rerender();
    },
  });

  instanceRef.current = render(React.createElement(App, makeProps()), {
    exitOnCtrlC: false,
    ...deps.streams,
  });
  await instanceRef.current.waitUntilExit();
  unmounted = true;
}
