import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../src/contracts/events.js";
import { createApprover, runRepl, type ReplDeps } from "../src/cli/repl.js";
import type { SlashDeps } from "../src/cli/slash.js";

/** 构造最小 runtime stub；只实现 REPL 用到的接口。 */
function makeRuntime() {
  const prompts: string[] = [];
  const rendered: AgentEvent[] = [];
  const runtime = {
    prompt: async (text: string) => {
      prompts.push(text);
      return { status: "completed" as const, eventCount: 3 };
    },
    compactNow: async () => true,
    subscribe: vi.fn(() => () => {}),
    setApprover: vi.fn(),
    abort: vi.fn(),
    agent: {
      reset: vi.fn(),
      state: { messages: [] as unknown[] },
    },
    setModel: vi.fn(),
    messageCount: 0,
  };
  return { runtime, prompts, rendered };
}

function makeDeps(lines: Array<string | null>, overrides: Partial<ReplDeps> = {}) {
  const { runtime, prompts } = makeRuntime();
  const output: string[] = [];
  let index = 0;
  const slash: SlashDeps = {
    sessionId: "s1",
    model: "mock/mock",
    sessions: [],
    skills: [],
    mcpStatuses: [],
    planMode: false,
    permissionMode: "ask",
    startNewSession: () => "new-id",
    resetContext: () => runtime.agent.reset(),
    attachSession: () => 0,
    resumeLatest: () => undefined,
    historyOf: () => [],
    costSummary: () => ({ runs: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalCost: 0, unpricedRuns: 0, legacyRuns: 0 }),
    recentCosts: () => [],
    availableModels: () => [],
    switchModel: async () => {},
    compact: async () => true,
    readEvents: () => [],
    requestExit: () => {},
  };
  const deps: ReplDeps = {
    runtime: runtime as never,
    render: () => {},
    slash,
    readLine: async () => lines[index++] ?? null,
    output: (line) => output.push(line),
    ...overrides,
  };
  return { deps, runtime, prompts, output };
}

/** 构造可控制 prompt 时序与 SIGINT 注入的 REPL 依赖。 */
function makeRuntimeWithDeferred(
  promptFn: (() => Promise<unknown>) | undefined,
  onInterrupt: (handler: () => void) => () => void,
) {
  const base = makeDeps(["触发任务", null]);
  if (promptFn) {
    (base.runtime as unknown as { prompt: unknown }).prompt = vi.fn(promptFn);
  }
  base.deps.onInterrupt = onInterrupt;
  return { runtime: base.runtime, deps: base.deps, prompts: base.prompts, output: base.output };
}

describe("取消传播", () => {
  it("运行中 Ctrl+C 调用 runtime.abort，不退出循环", async () => {
    let resolvePrompt!: (v: unknown) => void;
    let interrupt!: () => void;
    const off = vi.fn();
    const { runtime, deps } = makeRuntimeWithDeferred(
      () => new Promise((resolve) => { resolvePrompt = resolve; }),
      (handler) => { interrupt = handler; return off; },
    );
    const running = runRepl(deps);
    // 等 prompt 进入运行态
    await new Promise((r) => setImmediate(r));
    interrupt();
    expect(runtime.abort).toHaveBeenCalledTimes(1);
    resolvePrompt({ status: "aborted", eventCount: 1 });
    await running;
    expect(off).toHaveBeenCalledTimes(1);
  });

  it("空闲时（等待输入）Ctrl+C 退出循环", async () => {
    let interrupt!: () => void;
    const { prompts, deps } = makeRuntimeWithDeferred(
      undefined,
      (handler) => { interrupt = handler; return () => {}; },
    );
    // 模拟等待输入：中断后返回一行普通文本，验证循环不再处理它。
    let wake!: () => void;
    deps.readLine = () => new Promise((resolve) => { wake = () => resolve("不该被处理"); });
    const running = runRepl(deps);
    await new Promise((r) => setImmediate(r));
    interrupt();
    wake();
    await running;
    expect(prompts).toEqual([]);
  });
});

describe("人工审批交互", () => {
  const req = { toolCallId: "t1", toolName: "write", args: { path: "a.txt" }, reason: "write needs approval" };

  it("提示展示工具名、参数与理由", async () => {
    const output: string[] = [];
    const approver = createApprover(async () => "y", (line) => output.push(line));
    expect(await approver(req)).toBe("once");
    const text = output.join("\n");
    expect(text).toContain("[审批] write");
    expect(text).toContain("a.txt");
    expect(text).toContain("write needs approval");
    expect(text).toContain("[y] 允许一次");
  });

  it("l 返回 always，n 返回 reject", async () => {
    const approverL = createApprover(async () => "l", () => {});
    const approverN = createApprover(async () => "n", () => {});
    expect(await approverL(req)).toBe("always");
    expect(await approverN(req)).toBe("reject");
  });

  it("输入关闭或无法解析时安全默认拒绝", async () => {
    expect(await createApprover(async () => null, () => {})(req)).toBe("reject");
    expect(await createApprover(async () => "maybe", () => {})(req)).toBe("reject");
  });
});

describe("交互式 REPL", () => {
  it("多轮输入复用同一 runtime", async () => {
    const { deps, prompts } = makeDeps(["第一轮", "第二轮", null]);
    await runRepl(deps);
    expect(prompts).toEqual(["第一轮", "第二轮"]);
  });

  it("空行被跳过，不调用 prompt", async () => {
    const { deps, prompts } = makeDeps(["", "   ", "有效", null]);
    await runRepl(deps);
    expect(prompts).toEqual(["有效"]);
  });

  it("斜杠命令不进入模型 prompt", async () => {
    const { deps, prompts, output } = makeDeps(["/help", "/status", null]);
    await runRepl(deps);
    expect(prompts).toEqual([]);
    expect(output.join("\n")).toContain("/exit");
    expect(output.join("\n")).toContain("mock/mock");
  });

  it("/exit 终止循环", async () => {
    const { deps, prompts } = makeDeps(["/exit", "不该被调用"]);
    await runRepl(deps);
    expect(prompts).toEqual([]);
  });

  it("读取返回 null（Ctrl+D）正常退出", async () => {
    const { deps, output } = makeDeps([null]);
    await runRepl(deps);
    expect(output.at(-1)).toBe("已退出交互模式。");
  });

  it("读取抛错时不崩溃，仍走退出清理", async () => {
    const { deps, output } = makeDeps([], {
      readLine: async () => { throw new Error("stdin closed"); },
    });
    await runRepl(deps);
    expect(output.at(-1)).toBe("已退出交互模式。");
  });

  it("每轮输出执行状态", async () => {
    const { deps, output } = makeDeps(["问题", null]);
    await runRepl(deps);
    expect(output.join("\n")).toContain("[completed] 3 product events");
  });

  it("向 runtime 注入审批回调", async () => {
    const { deps, runtime } = makeDeps([null]);
    await runRepl(deps);
    expect(runtime.setApprover).toHaveBeenCalledTimes(1);
  });

  it("订阅只注册一次，避免事件重复渲染", async () => {
    const { deps } = makeDeps(["a", "b", "c", null]);
    const subscribe = vi.fn(() => () => {});
    (deps.runtime as unknown as { subscribe: typeof subscribe }).subscribe = subscribe;
    await runRepl(deps);
    expect(subscribe).toHaveBeenCalledTimes(1);
  });
});
