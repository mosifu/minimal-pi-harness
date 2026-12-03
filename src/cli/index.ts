#!/usr/bin/env node
import process from "node:process";
import { VERSION } from "../version.js";
import { ModelRegistry } from "../model/registry.js";
import { createPiTools } from "../pi/adapter.js";
import { TinyCodeRuntime } from "../pi/runtime.js";
import { PermissionManager, type PermissionMode } from "../permissions/manager.js";
import { HookBus } from "../features/hooks.js";
import { CheckpointStore } from "../features/checkpoint.js";
import { buildSystemPrompt } from "../features/project-memory.js";
import type { AgentEvent } from "../contracts/events.js";

/**
 * CLI 入口：装配 Pi Agent + 五类策略。
 *
 * Flow: argv → 解析模式 → ModelRegistry → 工具适配 → 权限/钩子/快照
 *       → TinyCodeRuntime → 事件渲染 → 退出码。
 *
 * 这里没有循环：prompt() 之后由 Pi Agent 自己转到终态。
 */
async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.includes("--version") || argv.includes("-v")) {
    process.stdout.write(`tinycode ${VERSION}\n`);
    return 0;
  }

  const projectRoot = process.cwd();
  const promptIndex = argv.findIndex((arg) => arg === "-p" || arg === "--print");
  const prompt =
    promptIndex >= 0 && argv[promptIndex + 1]
      ? argv[promptIndex + 1]!
      : "Explain the structure of this project.";

  const planMode = argv.includes("--plan");
  const modeArg = argv.indexOf("--permission-mode");
  const mode: PermissionMode = planMode
    ? "plan"
    : (modeArg >= 0 ? (argv[modeArg + 1] as PermissionMode) : "ask");
  const showHooks = argv.includes("--hooks");

  const models = new ModelRegistry();
  models.setMaxOutputTokens(16_384);
  const model = models.enableMock();
  const faux = models.mockHandle!;
  faux.setResponses([
    {
      role: "assistant",
      content: [
        { type: "text", text: "我先查看一下项目结构，然后给出结论。" },
        { type: "toolCall", id: "call_ls_1", name: "ls", arguments: {} },
      ],
      stopReason: "toolCall",
      timestamp: Date.now(),
    },
    "已完成只读巡检：项目包含 src、tests、docs 等目录。",
  ] as never[]);

  const permissions = new PermissionManager(projectRoot, mode);
  const hooks = new HookBus();
  const checkpoints = new CheckpointStore(projectRoot);

  if (showHooks) {
    hooks.register("PreToolUse", (ctx) => {
      process.stderr.write(`[hook] PreToolUse ${ctx.toolName ?? "?"}\n`);
    });
    hooks.register("PostToolUse", (ctx) => {
      process.stderr.write(`[hook] PostToolUse ${ctx.isError ? "error" : "ok"}\n`);
    });
    hooks.register("Stop", () => {
      process.stderr.write("[hook] Stop\n");
    });
  }

  const runtime = new TinyCodeRuntime({
    projectRoot,
    systemPrompt: buildSystemPrompt(
      "You are TinyCode. Read before changing. Use tools to verify claims.",
      projectRoot,
      planMode ? ["PLAN MODE: read-only; describe steps, do not modify files."] : [],
    ),
    model,
    streamFn: models.streamFn,
    tools: createPiTools(projectRoot),
    permissions,
    hooks,
    checkpoints,
  });

  runtime.subscribe((event: AgentEvent) => render(event));
  process.stderr.write(`[tinycode] Pi Agent 持有循环 · mode=${mode} · mock 脚本驱动\n`);

  const outcome = await runtime.prompt(prompt);
  process.stdout.write(`\n[${outcome.status}] ${outcome.eventCount} product events\n`);
  return outcome.status === "completed" ? 0 : 1;
}

function render(event: AgentEvent): void {
  switch (event.type) {
    case "message_delta":
      process.stdout.write(event.delta);
      break;
    case "tool_start":
      process.stdout.write(`\n● ${event.name} ${JSON.stringify(event.args)}\n`);
      break;
    case "tool_end": {
      const first = event.result.content.split("\n")[0] ?? "";
      process.stdout.write(`  ${event.result.isError ? "✗" : "✓"} ${first}\n`);
      break;
    }
    case "run_end":
      process.stdout.write("\n");
      break;
    default:
      break;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((cause: unknown) => {
    process.stderr.write(`${cause instanceof Error ? cause.stack : String(cause)}\n`);
    process.exit(1);
  });
