import readline from "node:readline";
import type { AgentEvent } from "../contracts/events.js";
import { parseApproval, type ApprovalRequest } from "../permissions/approval.js";
import type { TinyCodeRuntime } from "../pi/runtime.js";
import { executeSlashCommand, type SlashDeps } from "./slash.js";
import { completeCommand } from "./completion.js";

/**
 * 构造人工审批回调。
 *
 * 复用 REPL 的 readLine，避免与对话循环争抢 stdin。
 * 输入关闭或无法解析时一律拒绝——安全默认。
 *
 * @param readLine 读取一行的函数。
 * @param output   输出提示的函数。
 * @returns 可注入 runtime 的审批回调。
 */
export function createApprover(
  readLine: (prompt: string) => Promise<string | null>,
  output: (line: string) => void,
) {
  return async (request: ApprovalRequest) => {
    const args = JSON.stringify(request.args);
    output(`[审批] ${request.toolName} ${args.slice(0, 160)}`);
    output(`  理由: ${request.reason}`);
    output("  [y] 允许一次  [l] 永久允许该工具  [n] 拒绝");
    const answer = await readLine("  选择 (y/l/n): ");
    if (answer === null) return "reject" as const;
    return parseApproval(answer) ?? ("reject" as const);
  };
}

/** REPL 依赖；全部由 CLI 装配，便于测试时替换。 */
export interface ReplDeps {
  runtime: TinyCodeRuntime;
  render: (event: AgentEvent) => void;
  slash: SlashDeps;
  /** 读取一行；默认从 stdin。注入后可做确定性测试。 */
  readLine?: (prompt: string) => Promise<string | null>;
  /** 输出一行；默认 stdout。 */
  output?: (line: string) => void;
  /** 注册 Ctrl+C 处理器；默认挂 process SIGINT。注入后可确定性测试。 */
  onInterrupt?: (handler: () => void) => () => void;
}

/**
 * 交互式 REPL：同一个 runtime 多轮 prompt，上下文自然延续。
 *
 * Flow: 读取一行 → 斜杠命令直接执行 → 普通文本交给 runtime.prompt → 渲染事件 → 循环。
 * 副作用：读写终端、调用 runtime、会话落盘。
 * 退出方式：`/exit`、输入流结束（Ctrl+D）、读取抛错。
 *
 * @param deps 装配依赖。
 */
export async function runRepl(deps: ReplDeps): Promise<void> {
  const output = deps.output ?? ((line: string) => process.stdout.write(`${line}\n`));
  let exitRequested = false;
  let running = false;

  const requestExit = () => { exitRequested = true; };

  const defaultOnInterrupt = (handler: () => void): (() => void) => {
    process.on("SIGINT", handler);
    return () => { process.off("SIGINT", handler); };
  };
  const offInterrupt = (deps.onInterrupt ?? defaultOnInterrupt)(() => {
    if (running) {
      // Ctrl+C 取消当前 run，而不是杀进程；终态由 runtime.abort 落盘。
      output("^C 正在取消当前任务…");
      deps.runtime.abort();
    } else {
      requestExit();
    }
  });

  let rl: readline.Interface | undefined;
  // 用事件队列而非 question()：管道输入会一次性到达，question 只消费一条就结束。
  // line/close 事件驱动能保证 TTY 与管道两种输入都被逐行处理。
  const queue: string[] = [];
  let closed = false;
  let wake: (() => void) | undefined;

  const defaultReadLine = async (prompt: string): Promise<string | null> => {
    if (!rl) {
      rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
        terminal: Boolean(process.stdin.isTTY),
        // Tab 补全斜杠命令；普通输入不被改动。
        // 回调签名是 (line, callback)，Node 会在 TTY 下自动处理 Tab 键。
        completer: (line: string, callback: (err: Error | null, result?: [string[], string]) => void) => {
          const result = completeCommand(line);
          callback(null, [result.candidates, result.text]);
        },
      });
      rl.on("line", (line) => {
        queue.push(line);
        wake?.();
      });
      rl.on("close", () => {
        closed = true;
        wake?.();
      });
    }
    process.stdout.write(prompt);
    while (queue.length === 0 && !closed) {
      await new Promise<void>((resolve) => { wake = resolve; });
    }
    return queue.length > 0 ? queue.shift()! : null;
  };
  const readLine = deps.readLine ?? defaultReadLine;

  // 审批复用同一个输入队列——不能新开 readline，否则与主循环争抢 stdin。
  deps.runtime.setApprover(createApprover(readLine, output));

  // 只订阅一次；放在循环内会导致每轮多一个监听器，事件重复渲染。
  deps.runtime.subscribe(deps.render);
  output("交互模式：输入任务，或 /help 查看命令。Ctrl+D 退出。");

  try {
    while (!exitRequested) {
      let line: string | null;
      try {
        line = await readLine("> ");
      } catch {
        break;
      }
      if (line === null) break; // Ctrl+D
      // Ctrl+C 可能发生在等待输入期间；返回的行必须丢弃，不能继续执行。
      if (exitRequested) break;
      const trimmed = line.trim();
      if (!trimmed) continue;

      if (trimmed.startsWith("/")) {
        const lines = await executeSlashCommand(trimmed, {
          ...deps.slash,
          requestExit,
        });
        for (const text of lines) output(text);
        continue;
      }

      running = true;
      try {
        const outcome = await deps.runtime.prompt(trimmed);
        output(`[${outcome.status}] ${outcome.eventCount} product events`);
      } finally {
        running = false;
      }
    }
  } finally {
    offInterrupt();
    rl?.close();
    output("已退出交互模式。");
  }
}
