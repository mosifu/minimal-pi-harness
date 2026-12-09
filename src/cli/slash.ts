import { aggregateMetrics } from "../evaluation/metrics.js";
import { renderHistory } from "./history.js";
import { formatTrace, renderTrace, type TraceFilter } from "./trace.js";
import { renderContext } from "../context/stats.js";

/**
 * 斜杠命令解析与执行。
 *
 * 设计：解析是纯函数（可确定性测试），副作用通过 `SlashDeps` 注入。
 * 这样命令系统既不依赖 readline，也不依赖具体 CLI 装配。
 */

/** 斜杠命令的执行依赖；由 CLI 装配。 */
export interface SlashDeps {
  /** 当前会话 id，可为空。 */
  sessionId?: string;
  /** 当前模型标识。 */
  model: string;
  /** 会话摘要列表。 */
  sessions: Array<{ id: string; modifiedAt: string; messageCount: number; title?: string }>;
  /** 已发现技能名称。 */
  skills: string[];
  /** MCP 状态行。 */
  mcpStatuses: string[];
  /** 是否 plan 模式。 */
  planMode: boolean;
  /** 权限模式。 */
  permissionMode: string;
  /** 新建会话，返回新 id。 */
  startNewSession: () => string;
  /** 清空当前 Agent 上下文。 */
  resetContext: () => void;
  /** 附件会话，返回载入的消息数。 */
  attachSession: (id: string) => number;
  /**
   * 恢复当前工作目录最近修改的会话，返回会话 id 与载入消息数。
   * 无匹配会话时返回 undefined。
   */
  resumeLatest: () => { id: string; count: number } | undefined;
  /** 读取指定会话的历史消息文本；供恢复时展示。 */
  historyOf: (id: string) => import("@earendil-works/pi-agent-core").AgentMessage[];
  /** 列出可用模型；返回空表示无可用 provider。 */
  availableModels: () => string[];
  /** 切换模型；拒绝时抛错。 */
  switchModel: (ref: string) => Promise<void>;
  /** 手动触发压缩；返回是否发生压缩。 */
  compact: () => Promise<boolean>;
  /** 读取当前会话的事件日志。 */
  readEvents: () => import("../contracts/events.js").AgentEvent[];
  /** 读取费用汇总；省略 sessionId 时读全量。 */
  costSummary: (sessionId?: string) => import("../cost/ledger.js").CostSummary;
  /** 读取最近费用记录。 */
  recentCosts: (limit?: number) => import("../cost/ledger.js").CostRecord[];
  /** 读取上下文统计快照；未提供时 /context 提示不可用。 */
  contextSnapshot?: () => import("../context/stats.js").ContextSnapshot;
  /** 请求退出交互循环；由 REPL 注入。独立调用时可省略。 */
  requestExit?: () => void;
}

/** 命令解析结果。 */
export interface ParsedCommand {
  /** 命令名（小写，含前导斜杠）；非斜杠输入返回 undefined。 */
  name?: string;
  /** 命令后的参数字符串（已 trim）。 */
  argument: string;
}

/**
 * 解析一行输入。
 *
 * @param input 用户输入。
 * @returns 命令名与参数；普通文本返回 `{ argument: 原文 }`。
 */
export function parseCommand(input: string): ParsedCommand {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) return { argument: trimmed };
  const [name = "", ...rest] = trimmed.split(/\s+/);
  return { name: name.toLowerCase(), argument: rest.join(" ").trim() };
}

/** 帮助文本；每个命令一行，第一列用于提取命令名。 */
export const HELP_LINES: readonly string[] = [
  "/help              显示本帮助",
  "/new               开始新会话",
  "/clear             清空当前上下文（保留会话）",
  "/continue          恢复当前目录最近的会话（新窗口接续上一段对话）",
  "/resume [id]       恢复会话；省略 id 时列出全部",
  "/sessions          列出已保存的会话",
  "/model [ref]       切换模型；省略 ref 时列出可用模型",
  "/skills            列出已发现的技能",
  "/mcp               显示 MCP 服务器状态",
  "/compact           手动触发上下文压缩",
  "/context           显示上下文占用与距自动压缩的余量",
  "/trace [filter]    回放执行事件链；filter=all|llm|tool|agent|error",
  "/metrics           显示当前会话的运行指标",
  "/cost [all]        显示费用：默认当前会话，all 为全部",
  "/status            显示当前会话与配置状态",
  "/exit              退出交互模式",
];

/** 从帮助文本中提取命令名集合。 */
export const COMMAND_NAMES: ReadonlySet<string> = new Set(
  HELP_LINES.map((line) => line.split(/\s+/)[0]!),
);

/**
 * 执行一条斜杠命令。
 *
 * Flow: 解析 → 分派 → 调用注入依赖 → 返回可显示的行。
 * 副作用：全部通过 `deps`；本函数只编排。
 * 失败方式：依赖抛错时转为 `错误: ...` 文本行，不中断 REPL。
 *
 * @param input 用户输入的一行。
 * @param deps  执行依赖。
 * @returns 供终端显示的字符串数组。
 */
export async function executeSlashCommand(input: string, deps: SlashDeps): Promise<string[]> {
  const { name, argument } = parseCommand(input);
  if (!name) return [];

  switch (name) {
    case "/help":
      return [...HELP_LINES];

    case "/exit":
      deps.requestExit?.();
      return ["再见。"];

    case "/new": {
      const id = deps.startNewSession();
      deps.resetContext();
      // 只截长 id（UUID）；短 id 截断会丢失可辨识信息。
      const shown = id.length > 8 ? id.slice(0, 8) : id;
      return [`已开始新会话 ${shown}。`];
    }

    case "/clear":
      deps.resetContext();
      return ["当前上下文已清空（会话仍保留）。"];

    case "/sessions": {
      const list = deps.sessions;
      if (list.length === 0) return ["还没有会话。"];
      return list.slice(0, 20).map((s) =>
        `${s.id}  ${s.modifiedAt.slice(0, 16).replace("T", " ")}  ${s.title ?? "(无标题)"} (${s.messageCount} msgs)`,
      );
    }

    case "/continue": {
      const found = deps.resumeLatest();
      if (!found) return ["当前目录还没有可恢复的会话。"];
      return [
        `已接续最近的会话 ${found.id} (${found.count} 条消息)。`,
        ...renderHistory(deps.historyOf(found.id)),
      ];
    }

    case "/resume": {
      if (!argument) return executeSlashCommand("/sessions", deps);
      const count = deps.attachSession(argument);
      return [
        `已恢复会话 ${argument} (${count} 条消息)。`,
        ...renderHistory(deps.historyOf(argument)),
      ];
    }

    case "/model": {
      if (!argument) {
        const models = deps.availableModels();
        return models.length === 0
          ? ["没有检测到已配置密钥的 provider。"]
          : [`当前模型: ${deps.model}`, ...models.map((m) => `  ${m}`)];
      }
      try {
        await deps.switchModel(argument);
        return [`模型已切换为 ${argument}（下次 prompt 生效）。`];
      } catch (cause) {
        return [`错误: ${cause instanceof Error ? cause.message : String(cause)}`];
      }
    }

    case "/skills":
      return deps.skills.length === 0
        ? ["没有发现技能。"]
        : [`已发现 ${deps.skills.length} 个技能: ${deps.skills.join(", ")}`];

    case "/mcp":
      return deps.mcpStatuses.length === 0
        ? ["没有配置 MCP 服务器。"]
        : deps.mcpStatuses;

    case "/compact": {
      const done = await deps.compact();
      return [done ? "已压缩旧消息。" : "上下文未超过阈值，无需压缩。"];
    }

    case "/trace": {
      const events = deps.readEvents();
      if (events.length === 0) return ["还没有事件记录。"];
      const valid: TraceFilter[] = ["all", "llm", "tool", "agent", "error"];
      const filter = (valid.includes(argument as TraceFilter) ? argument : "all") as TraceFilter;
      const lines = formatTrace(events, filter);
      if (lines.length === 0) return [`没有匹配 ${filter} 的事件。`];
      return [`=== Execution trace (${lines.length} events, filter=${filter}) ===`, ...renderTrace(lines)];
    }

    case "/metrics": {
      const m = aggregateMetrics(deps.readEvents());
      if (m.runs === 0) return ["还没有可评估的运行记录。"];
      const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
      return [
        `=== Evaluation (${m.runs} runs) ===`,
        `success rate      ${pct(m.successRate)} (${m.completed}/${m.completed + m.failed + m.aborted})`,
        `tool failure rate ${pct(m.toolFailureRate)} (${m.totalToolCalls} calls)`,
        `tool reject rate  ${pct(m.toolRejectionRate)}`,
        `turns             ${m.totalTurns}`,
        `tokens            in=${m.totalInputTokens} out=${m.totalOutputTokens}`,
        `avg duration      ${Math.round(m.avgDurationMs)}ms`,
        `warnings          ${m.totalWarnings}`,
        `by tool           ${Object.entries(m.byTool).map(([k, v]) => `${k}=${v}`).join(", ") || "-"}`,
      ];
    }

    case "/cost": {
      const all = argument.trim().toLowerCase() === "all";
      const s = all ? deps.costSummary() : deps.costSummary(deps.sessionId);
      if (s.runs === 0) return ["还没有费用记录。"];
      const scope = all ? "全部会话" : "当前会话";
      return [
        `=== Cost (${scope}, ${s.runs} runs) ===`,
        `total cost        ¥${s.totalCost.toFixed(6)}`,
        `tokens            in=${s.inputTokens} out=${s.outputTokens}`,
        `cache             read=${s.cacheReadTokens} write=${s.cacheWriteTokens}`,
        `unpriced runs     ${s.unpricedRuns}`,
        ...(s.legacyRuns > 0
          ? [`⚠ legacy records  ${s.legacyRuns}（FIX-018 前旧口径，金额不可信；建议删除 costs.jsonl 重新累计）`]
          : []),
        "",
        "最近记录:",
        ...deps.recentCosts(5).map((r) =>
          `  ${r.cost.tier}  ¥${r.cost.totalCost.toFixed(6)}  ` +
          `in=${r.cost.billableInputTokens} out=${r.cost.outputTokens} ` +
          `cache=${r.cost.cacheReadTokens}  ${r.model}`),
      ];
    }

    case "/context":
      if (!deps.contextSnapshot) return ["上下文统计不可用（宿主未提供快照）"];
      return renderContext(deps.contextSnapshot());

    case "/status":
      return [
        `会话: ${deps.sessionId ?? "无"}`,
        `模型: ${deps.model}`,
        `权限模式: ${deps.permissionMode}${deps.planMode ? " (plan)" : ""}`,
        `技能: ${deps.skills.length}`,
        `MCP: ${deps.mcpStatuses.length}`,
      ];

    default:
      return [`未知命令: ${name}。输入 /help 查看可用命令。`];
  }
}
