import React, { useCallback, useState } from "react";
import { Box, Text, useInput, useStdout } from "ink";
import type { CostSummary } from "../cost/ledger.js";
import type { ApprovalRequest } from "../permissions/approval.js";
import { completeCommand, navigateHistory, pushHistory, type HistoryDirection } from "../cli/completion.js";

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

/** TUI 组件属性：纯受控，所有展示数据由 runTui 持有。 */
export interface AppProps {
  /** 展示行；由外部状态生成。 */
  lines: readonly DisplayLine[];
  /** 提交用户输入；外部负责回显与调用 runtime。 */
  onSubmit: (text: string) => Promise<void>;
  /** 斜杠命令；外部负责回显与退出。 */
  onCommand: (text: string) => Promise<void>;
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
}

/**
 * 全屏 TUI 主组件（纯受控）。
 *
 * 组件内只有输入框文本与 pending 两个 UI 状态；对话行、费用、审批全部由
 * runTui 通过 props 注入。这样 Ink 重渲染不会重复订阅事件或重复累积历史。
 */
export function App(props: AppProps): React.ReactElement {
  const { stdout } = useStdout();
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [history, setHistory] = useState<readonly string[]>([]);
  const [historyCursor, setHistoryCursor] = useState(-1);
  const [hint, setHint] = useState("");

  const submit = useCallback(async () => {
    const text = input.trim();
    if (!text || pending) return;
    setHistory((prev) => pushHistory(prev, text));
    setHistoryCursor(-1);
    setHint("");
    setInput("");
    setPending(true);
    try {
      if (text.startsWith("/")) await props.onCommand(text);
      else await props.onSubmit(text);
    } finally {
      setPending(false);
    }
  }, [input, pending, props]);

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
    if (key.tab) {
      // 只有输入 / 前缀时才补全，普通任务文本保持原样。
      const result = completeCommand(input);
      setInput(result.text);
      setHint(result.candidates.length > 1 ? result.candidates.join("  ") : "");
      return;
    }
    if (key.upArrow || key.downArrow) {
      const direction: HistoryDirection = key.upArrow ? "prev" : "next";
      const result = navigateHistory(history, historyCursor, direction, input);
      setInput(result.text);
      setHistoryCursor(result.cursor);
      return;
    }
    if (key.backspace || key.delete) {
      setInput((prev) => prev.slice(0, -1));
      setHint("");
      return;
    }
    if (key.ctrl && value === "c") {
      void props.onCommand("/exit");
      return;
    }
    if (value && !key.ctrl && !key.meta) {
      setInput((prev) => prev + value);
      setHint("");
    }
  }, { isActive: true });

  // Ink 的 useStdout 返回 WritableStream，实际 Node stdout 带 columns/rows。
  const terminal = stdout as (NodeJS.WritableStream & { columns?: number; rows?: number }) | undefined;
  const width = terminal?.columns ?? 80;
  const cost = props.getCost();
  const feeText = cost.runs === 0 ? "¥0.000000 (0 runs)"
    : `¥${cost.totalCost.toFixed(6)} (${cost.runs} runs${cost.unpricedRuns ? `, ${cost.unpricedRuns} 未定价` : ""}${cost.legacyRuns ? `, ⚠${cost.legacyRuns} 旧口径` : ""})`;

  return (
    <Box flexDirection="column" height={terminal?.rows ?? 24}>
      {/* 对话区 */}
      <Box flexDirection="column" flexGrow={1} paddingX={1}>
        {props.lines.slice(-40).map((line) => (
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

      {/* 候选提示：Tab 补全多候选时展示，避免盲猜 */}
      {hint ? (
        <Box paddingX={2}>
          <Text color="yellow" dimColor>{hint.slice(0, Math.max(0, width - 4))}</Text>
        </Box>
      ) : null}

      {/* 输入框 */}
      <Box borderStyle="round" borderColor={pending ? "gray" : "green"} paddingX={1} marginX={1}>
        <Text color="green" bold>{pending ? "… " : "> "}</Text>
        <Text>{input}</Text>
      </Box>
    </Box>
  );
}
