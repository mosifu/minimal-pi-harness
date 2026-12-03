import { spawn } from "node:child_process";
import fs from "node:fs";
import type { AgentTool } from "../contracts/tool.js";
import { ToolError } from "../contracts/errors.js";
import { displayPath, resolveWorkspacePath } from "./paths.js";
import { numberArg, stringArg } from "./args.js";

const HEAD_LIMIT = 50_000;
const TAIL_LIMIT = 50_000;
const DEFAULT_TIMEOUT = 120_000;
const MAX_TIMEOUT = 600_000;

/**
 * 只保留输出流首尾各一段的缓冲区。
 *
 * 这里有两道不同的闸门，保护的对象也不同：这 100k 的捕获上限保护**进程**，
 * 避免一条打印 1GB 的命令把内存打爆；上下文层更小的预算保护**模型窗口**。
 * 构建日志通常开头是配置回显、结尾是错误摘要，中间是重复进度——正好是可以丢的部分。
 */
class HeadTailBuffer {
  /** 保留的输出开头。 */
  private head = "";
  /** 保留的输出结尾；超过上限时从头部滑出并计入 dropped。 */
  private tail = "";
  /** 被丢弃的字符数，用于生成省略标记。 */
  private dropped = 0;

  push(chunk: string): void {
    let rest = chunk;
    if (this.head.length < HEAD_LIMIT) {
      const room = HEAD_LIMIT - this.head.length;
      this.head += rest.slice(0, room);
      rest = rest.slice(room);
    }
    if (rest.length === 0) return;

    this.tail += rest;
    if (this.tail.length > TAIL_LIMIT) {
      const overflow = this.tail.length - TAIL_LIMIT;
      this.tail = this.tail.slice(overflow);
      this.dropped += overflow;
    }
  }

  render(): string {
    if (this.dropped === 0) return this.head + this.tail;
    return `${this.head}\n[… ${this.dropped} characters omitted from the middle …]\n${this.tail}`;
  }
}

/**
 * `bash` 工具。
 *
 * Input:  `{ command, cwd?, timeoutMs? }`；`cwd` 受工作区守卫约束。
 * Output: stdout/stderr 合并文本，随后是 `[exit code: N]`、超时或中断注记；
 *         `details` 记录耗时与超时/中断标志。
 * Flow:   守卫 cwd → 用平台 shell 启动 → 数据送入首尾缓冲 →
 *         进程关闭时 resolve；超时/中断时按 SIGTERM→SIGKILL 升级终止。
 *
 * 非零退出码刻意**不算** `isError`：退出码与 stderr 正是模型需要用来推理的载荷。
 */
export const bashTool: AgentTool = {
  name: "bash",
  description:
    "Run a shell command inside the project (cwd defaults to the project root). " +
    "A non-zero exit code is reported in the output, not as a tool error — read it and decide. " +
    "Output is captured head+tail (100k chars); long-running commands are killed at the timeout.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to run." },
      cwd: { type: "string", description: "Working directory relative to the project root." },
      timeoutMs: { type: "number", description: "Timeout in ms (max 600000). Default 120000." },
    },
    required: ["command"],
  },

  async execute(args, ctx) {
    const command = stringArg(args, "command", { required: true });
    if (command.trim().length === 0) {
      throw new ToolError("`command` must not be empty.", "invalid_args");
    }

    const cwd = args.cwd
      ? resolveWorkspacePath(ctx.projectRoot, args.cwd)
      : ctx.projectRoot;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(cwd);
    } catch {
      throw new ToolError(`cwd does not exist: ${displayPath(ctx.projectRoot, cwd)}`, "invalid_args");
    }
    if (!stat.isDirectory()) {
      throw new ToolError(`cwd is not a directory: ${displayPath(ctx.projectRoot, cwd)}`, "invalid_args");
    }

    const timeoutMs = numberArg(args, "timeoutMs", {
      fallback: DEFAULT_TIMEOUT,
      min: 1_000,
      max: MAX_TIMEOUT,
    })!;

    if (ctx.signal.aborted) {
      return { content: "Not executed: the run was interrupted.", isError: true };
    }

    return await new Promise((resolve) => {
      const startedAt = Date.now();
      const buffer = new HeadTailBuffer();
      let timedOut = false;
      let aborted = false;
      let settled = false;

      const child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
        env: process.env,
      });

      const timer = setTimeout(() => {
        timedOut = true;
        terminate(child);
      }, timeoutMs);

      const onAbort = (): void => {
        aborted = true;
        terminate(child);
      };
      ctx.signal.addEventListener("abort", onAbort, { once: true });

      const cleanup = (): void => {
        clearTimeout(timer);
        ctx.signal.removeEventListener("abort", onAbort);
      };

      const finish = (result: { content: string; isError?: boolean }): void => {
        // close 与 error 事件可能都到达，只认第一个。
        if (settled) return;
        settled = true;
        cleanup();
        resolve({
          content: result.content,
          isError: result.isError,
          details: {
            command,
            cwd: displayPath(ctx.projectRoot, cwd),
            timedOut,
            aborted,
            durationMs: Date.now() - startedAt,
          },
        });
      };

      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        buffer.push(chunk);
        ctx.onUpdate?.(chunk);
      });
      child.stderr?.on("data", (chunk: string) => {
        buffer.push(chunk);
        ctx.onUpdate?.(chunk);
      });

      child.on("error", (cause) => {
        finish({ content: `Failed to start command: ${cause.message}`, isError: true });
      });

      child.on("close", (code, signal) => {
        const output = buffer.render().trimEnd();
        const notes: string[] = [];
        if (timedOut) notes.push(`[command timed out after ${timeoutMs}ms]`);
        if (aborted) notes.push("[command interrupted]");
        if (code !== null && code !== 0) notes.push(`[exit code: ${code}]`);
        if (code === null && signal && !timedOut && !aborted) notes.push(`[terminated by signal ${signal}]`);

        const body = output.length > 0 ? output : "(no output)";
        finish({ content: [body, ...notes].join("\n\n") });
      });
    });
  },
};

/**
 * 终止命令进程。
 *
 * @param child spawn 返回的子进程。
 * @returns 无返回值；幂等，已终止或没有 pid 时直接返回。
 */
function terminate(child: ReturnType<typeof spawn>): void {
  if (child.killed || child.pid === undefined) return;
  if (process.platform === "win32") {
    // Windows 上 shell 拥有它的子进程；必须杀整棵树，
    // 否则被拉起的测试进程可能活得比本次 run 还久。
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }).on(
      "error",
      () => child.kill(),
    );
    return;
  }
  child.kill("SIGTERM");
  setTimeout(() => {
    if (!child.killed) child.kill("SIGKILL");
  }, 2_000).unref();
}
