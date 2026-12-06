import type { AgentEvent } from "../contracts/events.js";

/** 事件过滤类别；all 表示不过滤。 */
export type TraceFilter = "all" | "llm" | "tool" | "agent" | "error";

/** 一行 trace 的渲染结果。 */
export interface TraceLine {
  /** 事件在 run 内的相对毫秒。 */
  elapsedMs: number;
  /** 事件 id。 */
  eventId: string;
  /** 缩进后的事件名。 */
  label: string;
  /** 事件摘要。 */
  detail: string;
}

/** 事件类型 → 过滤类别。notice(warn) 归入 error。 */
function categoryOf(event: AgentEvent): Exclude<TraceFilter, "all"> {
  switch (event.type) {
    case "message_delta":
    case "message_end":
    case "usage_reported":
      return "llm";
    case "tool_approved":
    case "tool_rejected":
    case "tool_start":
    case "tool_end":
      return "tool";
    case "notice":
      return event.level === "warn" ? "error" : "agent";
    case "run_start":
    case "run_end":
    case "turn_start":
    case "turn_end":
      return "agent";
  }
}

/** 事件的可读摘要；只取结构化字段，不输出完整消息体。 */
function detailOf(event: AgentEvent): string {
  switch (event.type) {
    case "run_start": return "run started";
    case "run_end": return event.status;
    case "turn_start": return `turn ${event.turn + 1}`;
    case "turn_end": return `turn ${event.turn + 1} ended`;
    case "message_delta": return event.delta.replace(/\s+/g, " ").slice(0, 60);
    case "message_end": return `role=${(event.message as { role?: string }).role ?? "?"}`;
    case "tool_approved": return `${event.name} · ${event.mode} · ${event.reason}`;
    case "tool_rejected": return `${event.name} · ${event.source}: ${event.reason}`;
    case "tool_start": return `${event.name} ${JSON.stringify(event.args).slice(0, 80)}`;
    case "tool_end": return `${event.name} ${event.result.isError ? "error" : "ok"} · ${event.durationMs}ms`;
    case "notice": return `${event.level}: ${event.message.slice(0, 80)}`;
    case "usage_reported":
      return `in=${event.usage.inputTokens} out=${event.usage.outputTokens} tools=${event.toolCalls} ${event.durationMs}ms`;
  }
}

/**
 * 把事件日志格式化为 trace 行。
 *
 * Flow: 事件数组 → 按 filter 筛选 → 相对时间/缩进/摘要 → TraceLine[]。
 * 纯函数：不读文件、不依赖 runtime，可确定性测试。
 *
 * @param events 事件日志（按 sequence 顺序）。
 * @param filter 过滤类别。
 * @param runId  只看指定 run；不传则看全部。
 * @returns 可读的 trace 行。
 */
export function formatTrace(
  events: readonly AgentEvent[],
  filter: TraceFilter = "all",
  runId?: string,
): TraceLine[] {
  const selected = events.filter((e) =>
    (!runId || e.runId === runId) && (filter === "all" || categoryOf(e) === filter),
  );
  if (selected.length === 0) return [];
  const baseAt = Math.min(...selected.map((e) => e.at));
  return selected.map((event) => ({
    elapsedMs: event.at - baseAt,
    eventId: event.eventId,
    label: indentOf(event) + event.type,
    detail: detailOf(event),
  }));
}

/** 按四级嵌套缩进：run / turn / message|tool。 */
function indentOf(event: AgentEvent): string {
  if (event.type.startsWith("run_") || event.type === "usage_reported" || event.type === "notice") return "";
  if (event.type.startsWith("turn_")) return "  ";
  return "    ";
}

/**
 * 校验工具事件序列的不变量。
 *
 * 规则：被拒的调用不得有 tool_start/tool_end；已执行的调用必须有
 * tool_start 与成对的 tool_end。授权事件只是事实记录，不改变执行状态。
 *
 * @param events 事件日志。
 * @returns 违规说明；全部合法返回空数组。
 */
export function validateToolSequence(events: readonly AgentEvent[]): string[] {
  const problems: string[] = [];
  const byCall = new Map<string, Set<AgentEvent["type"]>>();
  for (const event of events) {
    if (!("toolCallId" in event)) continue;
    const id = String((event as { toolCallId: string }).toolCallId);
    if (!byCall.has(id)) byCall.set(id, new Set());
    byCall.get(id)!.add(event.type);
  }
  for (const [id, types] of byCall) {
    // tool_start 是"准备调用"，被拒时也可能已发出；真正的执行证据是 tool_end。
    if (types.has("tool_rejected") && types.has("tool_end")) {
      problems.push(`${id}: rejected call has tool_end`);
    }
    if (types.has("tool_start") && !types.has("tool_end") && !types.has("tool_rejected")) {
      problems.push(`${id}: started call has no end`);
    }
    if (types.has("tool_end") && !types.has("tool_start")) {
      problems.push(`${id}: ended call has no start`);
    }
    if (types.has("tool_approved") && types.has("tool_rejected")) {
      problems.push(`${id}: both approved and rejected`);
    }
  }
  return problems;
}

/**
 * 把 trace 行渲染为终端文本。
 *
 * @param lines trace 行。
 * @returns 每行形如 `00:01.234  turn_start  turn 1`。
 */
export function renderTrace(lines: readonly TraceLine[]): string[] {
  return lines.map((line) => {
    const total = Math.max(0, line.elapsedMs);
    const seconds = Math.floor(total / 1000);
    const ms = total % 1000;
    const stamp = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
    return `${stamp}  ${line.label.padEnd(18)} ${line.detail}`;
  });
}
