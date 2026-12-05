import { isReadOnlyTool } from "../pi/adapter.js";
import { ToolError } from "../contracts/errors.js";
import { resolveWorkspacePath } from "../tools/paths.js";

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

/**
 * 需要校验路径参数的 SAFE 动词。
 *
 * 这些命令在 SAFE 白名单里，但能读取任意文件——若不校验路径，
 * `cat ../../etc/passwd` 会绕过 read/grep/find/ls 执行的路径守卫。
 * 非文件命令（git status / npm test / echo / pwd）不需要此项。
 */
const PATH_BEARING_VERBS = new Set(["cat", "head", "tail", "wc", "grep", "find", "ls"]);

/**
 * 提取命令中显式的路径参数，跳过选项与选项值。
 *
 * 保守策略：只识别形如 `-n 5` / `--color=auto` 的常见选项，
 * 遇到无法解析的 shell 结构（变量、重定向、glob）就跳过该参数，
 * 由 SAFE 动词匹配与后续执行层决定，不在这里误拒。
 *
 * @returns 可能是路径的参数字符串数组。
 */
function extractPathArgs(segment: string): string[] {
  const tokens = segment.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  const paths: string[] = [];
  // 跳过选项及其取值：只处理已知带值选项，避免把 -n 5 的 5 当路径。
  const valuedFlags = new Set(["-n", "-c", "-m", "-A", "-B", "-C", "--color", "--include", "--exclude", "--max-count"]);
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.startsWith("-")) {
      if (valuedFlags.has(token) && i + 1 < tokens.length) i += 1;
      continue;
    }
    const clean = token.replace(/^["']|["']$/g, "");
    // 含 shell 元字符/通配符的参数不做静态解析。
    if (/[$*?{}`]/.test(clean)) continue;
    paths.push(clean);
  }
  return paths;
}

/**
 * 校验 SAFE 命令的路径参数是否都在工作区内。
 *
 * @returns 越界路径的可读说明；全部在范围内返回 undefined。
 */
export function findOutsidePath(command: string, projectRoot: string): string | undefined {
  for (const segment of command.split(/&&|;|\|/).map((s) => s.trim()).filter(Boolean)) {
    const verb = segment.match(/^([a-z]+)/i)?.[1]?.toLowerCase() ?? "";
    if (!PATH_BEARING_VERBS.has(verb)) continue;
    for (const candidate of extractPathArgs(segment)) {
      try {
        resolveWorkspacePath(projectRoot, candidate);
      } catch (cause) {
        if (cause instanceof ToolError && cause.code === "outside_workspace") {
          return `${verb} ${candidate}: path outside project directory`;
        }
        // 其他错误（悬空链接、IO 失败）不在权限层判定，交由执行层处理。
      }
    }
  }
  return undefined;
}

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
      if (risk === "safe") {
        // SAFE 动词里的 cat/head/tail/grep 等能读任意文件，必须过路径守卫，
        // 否则 bash 成为 read/grep/find/ls 守卫的旁路（R5）。
        const outside = findOutsidePath(String(args.command ?? ""), this.projectRoot);
        if (outside) return { action: "deny", reason: outside };
        return { action: "allow", reason: "safe command" };
      }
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
