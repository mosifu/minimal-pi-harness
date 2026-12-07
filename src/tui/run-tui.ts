import React from "react";
import { render } from "ink";
import type { AgentEvent } from "../contracts/events.js";
import { executeSlashCommand, HELP_LINES, type SlashDeps } from "../cli/slash.js";
import { renderHistory } from "../cli/history.js";
import type { ApprovalDecision, ApprovalRequest } from "../permissions/approval.js";
import type { TinyCodeRuntime } from "../pi/runtime.js";
import { App, type DisplayLine } from "./App.js";

/** TUI 装配依赖：与 CLI 共用 runtime 与 slash，不重复实现业务逻辑。 */
export interface TuiDeps {
  runtime: TinyCodeRuntime;
  slash: SlashDeps;
  model: string;
  mode: string;
  initialMessages: readonly import("@earendil-works/pi-agent-core").AgentMessage[];
  /** 退出回调；由 CLI 负责 MCP shutdown 与进程退出。 */
  onExit: () => void;
}

/**
 * 启动全屏 TUI。
 *
 * Flow: 订阅 runtime 事件 → App 展示 → 用户输入 → prompt / 斜杠命令
 *       → 审批请求通过 Promise 桥接到 React 状态 → 答复回传 runtime。
 *
 * @param deps 装配依赖。
 */
export async function runTui(deps: TuiDeps): Promise<void> {
  // 把历史消息转成展示行；工具结果不展示，与 CLI 的 renderHistory 口径一致。
  const initialLines: DisplayLine[] = [];
  for (const line of renderHistory([...deps.initialMessages])) {
    const isHeader = line.startsWith("---");
    initialLines.push({
      id: `h-${initialLines.length}`,
      speaker: isHeader ? "system" : line.startsWith("> ") ? "you" : "assistant",
      text: isHeader ? line : line.replace(/^> |^ {2}/, ""),
    });
  }

  // 审批桥接：runtime 等待 Promise，React 状态提供答复按钮。
  let resolveApproval: ((d: ApprovalDecision) => void) | undefined;
  let pendingApproval: ApprovalRequest | undefined;
  const rerenderRef: { current: () => void } = { current: () => undefined };

  const approver = (request: ApprovalRequest): Promise<ApprovalDecision> =>
    new Promise((resolve) => {
      pendingApproval = request;
      resolveApproval = resolve;
      rerenderRef.current();
    });
  deps.runtime.setApprover(approver);

  let exitRequested = false;
  const onCommand = async (text: string): Promise<string[]> => {
    const lines = await executeSlashCommand(text, {
      ...deps.slash,
      requestExit: () => { exitRequested = true; deps.onExit(); },
    });
    return lines;
  };

  /** 构造组件 props；订阅只在首次传入，重渲染时传 noop。 */
  const makeProps = (subscribe: boolean) => ({
    initialLines,
    model: deps.model,
    mode: deps.mode,
    busy: false,
    approval: pendingApproval,
    onSubscribe: subscribe
      ? (handler: (event: AgentEvent) => void) => deps.runtime.subscribe(handler)
      : () => undefined,
    getCost: () => deps.slash.costSummary(),
    onSubmit: async (text: string) => { await deps.runtime.prompt(text); },
    onCommand,
    onApproval: (answer: "y" | "l" | "n") => {
      resolveApproval?.(answer === "y" ? "once" : answer === "l" ? "always" : "reject");
      resolveApproval = undefined;
      pendingApproval = undefined;
      rerenderRef.current();
    },
  });

  const instance = render(React.createElement(App, makeProps(true)), { exitOnCtrlC: false });

  rerenderRef.current = () => {
    // 用同样的 props 重新 render，Ink 会 diff 并只重绘变化部分。
    instance.rerender(React.createElement(App, makeProps(false)));
  };

  await instance.waitUntilExit();
  if (exitRequested) deps.onExit();
}

/** 供 CLI 帮助文本使用：TUI 命令提示。 */
export const TUI_HINTS = HELP_LINES.slice(0, 4);
