import { isReadOnlyTool } from "../pi/adapter.js";

/**
 * Shell 命令风险分级。
 *
 * 三级：safe（只读）/ write（可能改文件）/ destructive（灾难性）。
 * 命令先按 && ; | 分段，逐段取最高风险；未知动词按 write 处理。
 */
export type Risk = "safe" | "write" | "destructive";

const SAFE = /^(git (status|log|diff|show|branch)|ls|cat|head|tail|wc|pwd|echo|grep|find|node --version|npm test|npm run (test|build|typecheck|lint)|pytest|python -m pytest)\b/i;
/**
 * 输出重定向会把只读动词变成写操作。
 *
 * SAFE 只匹配命令开头的动词，`echo x > file` 曾因此被判 safe，
 * 在 headless 下直接放行——这是一条绕过非只读闸门的写入路径。
 * 采取保守策略：段内出现 `>` 一律降级为 write，包括引号中的 `>`（宁可误拒，不可漏放）。
 * 输入重定向 `<` 不写文件，不在拦截范围。
 */
const OUTPUT_REDIRECT = />/;
const DESTRUCTIVE = [
  /(^|\s)rm\s+(-[a-z]*[rf][a-z]*\s+)+\//i,
  /(^|\s)rm\s+-rf\s+(\/|~|\*)/i,
  /\bmkfs\b/i,
  /\bdd\s+.*\bof=\/dev\//i,
  /:\(\)\{.*:\|.*\}/,
  /\bcurl\b.*\|\s*(sh|bash)\b/i,
  /\bwget\b.*\|\s*(sh|bash)\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bsudo\b/i,
];

/** @returns 分段后的最高风险等级。 */
export function classify(command: string): Risk {
  // “下载后直接执行”是绕过分段的典型手法，必须在按 | 拆分之前拦住。
  if (/\b(curl|wget)\b.*\|\s*(sh|bash)\b/i.test(command)) return "destructive";
  const segments = command.split(/&&|;|\|/).map((s) => s.trim()).filter(Boolean);
  let risk: Risk = "safe";
  for (const segment of segments) {
    const current = classifySegment(segment);
    if (current === "destructive") return "destructive";
    if (current === "write") risk = "write";
  }
  return risk;
}

function classifySegment(segment: string): Risk {
  if (DESTRUCTIVE.some((re) => re.test(segment))) return "destructive";
  // 重定向检查必须在 SAFE 动词匹配之前，否则 echo/cat 带 > 会被误判为只读。
  if (OUTPUT_REDIRECT.test(segment)) return "write";
  if (SAFE.test(segment)) return "safe";
  return "write";
}

export type PermissionAction = "allow" | "ask" | "deny";
export type PermissionMode = "ask" | "auto" | "plan";

export interface PermissionDecision {
  action: PermissionAction;
  reason: string;
}

/**
 * 四站闸门：硬拒绝 → 静态规则 → 会话记忆 → mode=auto → 人工回调。
 *
 * 无人工回调（headless）时 ASK 一律 deny，这是安全默认。
 * `plan` 模式下所有写操作都被拒绝，只留只读工具——Plan Mode 就靠它实现。
 */
export class PermissionManager {
  private readonly remembered = new Set<string>();
  private mode: PermissionMode;

  constructor(
    private readonly projectRoot: string,
    mode: PermissionMode = "ask",
  ) {
    this.mode = mode;
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  getMode(): PermissionMode {
    return this.mode;
  }

  remember(toolName: string): void {
    this.remembered.add(toolName);
  }

  /**
   * @param toolName 工具名。
   * @param args     调用参数；bash 工具从中取 `command`。
   * @param hasHuman 是否挂了人工审批回调。
   */
  check(toolName: string, args: Record<string, unknown>, hasHuman: boolean): PermissionDecision {
    if (toolName === "bash") {
      const risk = classify(String(args.command ?? ""));
      if (risk === "destructive") return { action: "deny", reason: "destructive command" };
      if (this.mode === "plan" && risk !== "safe") {
        return { action: "deny", reason: "plan mode is read-only" };
      }
      if (risk === "safe") return { action: "allow", reason: "safe command" };
    } else if (!isReadOnlyTool(toolName)) {
      if (this.mode === "plan") return { action: "deny", reason: "plan mode is read-only" };
      if (this.mode === "auto") return { action: "allow", reason: "auto mode" };
    } else {
      return { action: "allow", reason: "read-only tool inside workspace" };
    }

    if (this.remembered.has(toolName)) return { action: "allow", reason: "remembered" };
    if (this.mode === "auto") return { action: "allow", reason: "auto mode" };
    if (hasHuman) return { action: "ask", reason: "awaiting approval" };
    return { action: "deny", reason: "headless mode denies ASK" };
  }
}
