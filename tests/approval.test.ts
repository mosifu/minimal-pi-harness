import { describe, expect, it } from "vitest";
import { parseApproval, resolveApproval } from "../src/permissions/approval.js";

describe("审批输入解析", () => {
  it("常见肯定输入映射为 once", () => {
    for (const input of ["", "y", "YES", "a", "once", " once "]) {
      expect(parseApproval(input)).toBe("once");
    }
  });

  it("always 映射为 always", () => {
    expect(parseApproval("l")).toBe("always");
    expect(parseApproval("Always")).toBe("always");
  });

  it("否定输入映射为 reject", () => {
    for (const input of ["n", "no", "r", "REJECT"]) {
      expect(parseApproval(input)).toBe("reject");
    }
  });

  it("无法识别的输入返回 null（安全默认拒绝）", () => {
    expect(parseApproval("maybe")).toBeNull();
    expect(parseApproval("1")).toBeNull();
  });
});

describe("审批决策合并", () => {
  it("静态放行不需要人工", () => {
    expect(resolveApproval("allow")).toBe("allow");
    expect(resolveApproval("allow", "reject")).toBe("allow");
  });

  it("静态拒绝不可被人工覆盖", () => {
    expect(resolveApproval("deny", "once")).toBe("deny");
    expect(resolveApproval("deny", "always")).toBe("deny");
  });

  it("ask 时 once/always 放行，reject 拒绝", () => {
    expect(resolveApproval("ask", "once")).toBe("allow");
    expect(resolveApproval("ask", "always")).toBe("allow");
    expect(resolveApproval("ask", "reject")).toBe("deny");
  });

  it("ask 无响应或无效响应保持 ask（不误放行）", () => {
    expect(resolveApproval("ask")).toBe("ask");
    expect(resolveApproval("ask", null)).toBe("ask");
  });

  it("安全不变式：任何路径都不会把 deny 变成 allow", () => {
    const answers = [undefined, null, "once", "always", "reject"] as const;
    for (const answer of answers) {
      expect(resolveApproval("deny", answer)).toBe("deny");
    }
  });
});
