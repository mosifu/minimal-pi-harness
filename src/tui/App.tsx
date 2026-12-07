import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, Text, useInput, useStdout } from "ink";
import type { AgentEvent } from "../contracts/events.js";
import type { CostSummary } from "../cost/ledger.js";
import type { ApprovalRequest } from "../permissions/approval.js";

/** 一条展示用的对话行。 */
export interface DisplayLine {
  /** 行 id，用于 React key。 */
  id: string;
  /** 角色或来源标签。 */
  speaker: string;
  /** 文本内容。 */
  text: string;
  /** 是否错误行。 */
  isError?: boolean;
}

/** TUI 组件属性。 */
export interface AppProps {
  /** 展示历史（启动恢复时已有）。 */
  initialLines: DisplayLine[];
  /** 订阅 Agent 事件；由 CLI 注入，TUI 不知道 runtime 细节。 */
  onSubscribe: (handler: (event: AgentEvent) => void) => void;
  /** 提交用户输入的回调。 */
  onSubmit: (text: string) => Promise<void>;
  /** 斜杠命令回调；返回要显示的行。 */
  onCommand: (text: string) => Promise<string[]>;
  /** 费用汇总读取器。 */
  getCost: () => CostSummary;
  /** 当前模型标签。 */
  model: string;
  /** 权限模式。 */
  mode: string;
  /** 审批请求；非空时显示确认条并等待输入。 */
  approval?: ApprovalRequest;
  /** 审批答复回调。 */
  onApproval?: (answer: "y" | "l" | "n") => void;
  /** 忙碌状态。 */
  busy: boolean;
}

/** 把事件转成可展示行；流式 delta 单独处理，不在此函数中。 */
function eventLine(event: AgentEvent, seq: number): DisplayLine | null {
  switch (event.type) {
    case "message_delta":
      return { id: `${event.eventId}-d${seq}`, speaker: "assistant", text: event.delta };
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
 * 把流式增量合并到展示行：末行是 assistant 时追加，否则新建一行。
 *
 * 纯函数：便于确定性测试，避免一次 run 产生数百行刷屏。
 *
 * @param lines 当前展示行。
 * @param delta 新到达的文本增量。
 * @returns 新的展示行数组。
 */
export function appendDelta(lines: readonly DisplayLine[], delta: string): DisplayLine[] {
  const last = lines[lines.length - 1];
  if (last?.speaker === "assistant") {
    return [...lines.slice(0, -1), { ...last, text: last.text + delta }];
  }
  return [...lines, {
    id: `assistant-${lines.length}`,
    speaker: "assistant",
    text: delta,
  }].slice(-500);
}

/**
 * 全屏 TUI 主组件。
 *
 * 渲染策略：事件驱动、叫了才动——只有新事件 / 输入变化 / 命令返回才 setState，
 * 没有定时器、没有幽灵刷新。输入框聚焦时边框高亮，一眼判断控制权归属。
 */
export function App(props: AppProps): React.ReactElement {
  const { stdout } = useStdout();
  const [lines, setLines] = useState<DisplayLine[]>(props.initialLines);
  const [input, setInput] = useState("");
  const [cost, setCost] = useState<CostSummary>(props.getCost());
  const seqRef = useRef(0);
  const [pending, setPending] = useState(false);

  /** 追加展示行；最多保留 500 行，避免长会话内存增长。 */
  const push = useCallback((line: DisplayLine) => {
    setLines((prev) => [...prev, line].slice(-500));
  }, []);

  /** 事件到达：转为行并刷新费用（usage_reported 时）。 */
  const onEvent = useCallback((event: AgentEvent) => {
    // 流式增量合并到最后一条 assistant 行，否则一次 run 会产生数百行刷屏。
    if (event.type === "message_delta") {
      setLines((prev) => appendDelta(prev, event.delta));
      return;
    }
    const line = eventLine(event, seqRef.current++);
    if (line) push(line);
    if (event.type === "usage_reported") setCost(props.getCost());
  }, [push, props]);

  // 只订阅一次：event handler 通过 ref 取最新闭包，避免重渲染时重复订阅。
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;
  useEffect(() => {
    props.onSubscribe((event) => handlerRef.current(event));
    // onSubscribe 在 App 生命周期内不变；重渲染传 noop 不应触发重新订阅。
  }, []);

  const submit = useCallback(async () => {
    const text = input.trim();
    if (!text || pending) return;
    setInput("");
    setPending(true);
    push({ id: `u-${Date.now()}`, speaker: "you", text });
    try {
      if (text.startsWith("/")) {
        const out = await props.onCommand(text);
        for (const line of out) push({ id: `c-${Date.now()}-${line}`, speaker: "system", text: line });
      } else {
        await props.onSubmit(text);
      }
    } finally {
      setCost(props.getCost());
      setPending(false);
    }
  }, [input, pending, props, push]);

  useInput((value, key) => {
    // 审批态：只接受 y/l/n，其他输入忽略。
    if (props.approval) {
      if (value === "y" || value === "l" || value === "n") props.onApproval?.(value);
      return;
    }
    if (key.return) {
      void submit();
      return;
    }
    if (key.backspace || key.delete) {
      setInput((prev) => prev.slice(0, -1));
      return;
    }
    if (key.ctrl && value === "c") {
      props.onCommand("/exit").catch(() => undefined);
      return;
    }
    if (value && !key.ctrl && !key.meta) setInput((prev) => prev + value);
  }, { isActive: true });

  // Ink 的 useStdout 返回 WritableStream，实际 Node stdout 带 columns/rows。
  const terminal = stdout as (NodeJS.WritableStream & { columns?: number; rows?: number }) | undefined;
  const width = terminal?.columns ?? 80;
  const feeText = cost.runs === 0 ? "¥0.000000 (0 runs)"
    : `¥${cost.totalCost.toFixed(6)} (${cost.runs} runs${cost.unpricedRuns ? `, ${cost.unpricedRuns} 未定价` : ""})`;

  return (
    <Box flexDirection="column" height={terminal?.rows ?? 24}>
      {/* 对话区 */}
      <Box flexDirection="column" flexGrow={1} paddingX={1}>
        {lines.slice(-40).map((line) => (
          <Box key={line.id} flexDirection="row">
            <Text color={line.speaker === "you" ? "green" : line.speaker === "gate" ? "yellow" : line.isError ? "red" : "cyan"} bold>
              {line.speaker === "you" ? "> " : `${line.speaker}: `}
            </Text>
            <Text wrap="wrap" color={line.isError ? "red" : undefined}>{line.text}</Text>
          </Box>
        ))}
      </Box>

      {/* 审批条 */}
      {props.approval ? (
        <Box borderStyle="round" borderColor="yellow" paddingX={1} marginX={1}>
          <Text color="yellow">
            审批 {props.approval.toolName} {JSON.stringify(props.approval.args).slice(0, Math.max(0, width - 40))}
            {"  [y]一次 [l]永久 [n]拒绝"}
          </Text>
        </Box>
      ) : null}

      {/* 状态栏：模型 / 模式 / 费用 / token */}
      <Box borderStyle="single" borderColor="gray" paddingX={1} marginX={1}>
        <Text dimColor>
          {props.model} · {props.mode} · fee {feeText} · in {cost.inputTokens} out {cost.outputTokens} cache {cost.cacheReadTokens}
        </Text>
      </Box>

      {/* 输入框 */}
      <Box borderStyle="round" borderColor={pending ? "gray" : "green"} paddingX={1} marginX={1}>
        <Text color="green" bold>{pending ? "… " : "> "}</Text>
        <Text>{input}</Text>
      </Box>
    </Box>
  );
}
