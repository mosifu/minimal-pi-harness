/**
 * 人工审批协议。
 *
 * Runtime 只定义请求/响应形状与决策转换，不关心审批界面是 readline、
 * Web 弹窗还是 IDE 插件——具体交互由调用方注入。
 */

/** 一次工具调用的人工审批请求。 */
export interface ApprovalRequest {
  /** 工具调用 id，与 tool_start / tool_end 关联。 */
  toolCallId: string;
  /** 工具名。 */
  toolName: string;
  /** 已解析的调用参数；界面可据此显示完整输入。 */
  args: Record<string, unknown>;
  /** 静态闸门给出的理由，用于解释"为什么需要审批"。 */
  reason: string;
}

/** 用户对审批的响应。 */
export type ApprovalDecision =
  /** 只批准本次调用。 */
  | "once"
  /** 批准该工具后续所有调用（会话内有效）。 */
  | "always"
  /** 拒绝本次调用。 */
  | "reject";

/** 审批回调；返回 null / undefined 视为拒绝（安全默认）。 */
export type Approver = (request: ApprovalRequest) => Promise<ApprovalDecision | null | undefined>;

/**
 * 把静态决策与人工响应合并为最终放行判断。
 *
 * 纯函数：runtime 只负责取输入与执行副作用（remember），
 * 判断本身可确定性测试。
 *
 * @param staticAction 静态闸门返回的动作。
 * @param answer       人工响应；未审批时为 undefined。
 * @returns `allow` / `deny` / `ask`（仍需审批）。
 */
export function resolveApproval(
  staticAction: "allow" | "deny" | "ask",
  answer?: ApprovalDecision | null,
): "allow" | "deny" | "ask" {
  if (staticAction === "deny") return "deny";
  if (staticAction === "allow") return "allow";
  if (answer === "once" || answer === "always") return "allow";
  if (answer === "reject") return "deny";
  return "ask";
}

/** 把原始输入解析为审批决策；无法识别时返回 null（拒绝）。 */
export function parseApproval(input: string): ApprovalDecision | null {
  switch (input.trim().toLowerCase()) {
    case "":
    case "y":
    case "yes":
    case "a":
    case "once":
      return "once";
    case "l":
    case "always":
      return "always";
    case "n":
    case "no":
    case "r":
    case "reject":
      return "reject";
    default:
      return null;
  }
}
