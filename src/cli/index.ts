#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { VERSION } from "../version.js";
import { USAGE } from "./usage.js";
import { ModelRegistry } from "../model/registry.js";
import { createPiTools } from "../pi/adapter.js";
import { createBuiltinTools } from "../tools/index.js";
import { accumulateUsage, DEFAULT_COMPACT_THRESHOLD } from "../context/stats.js";
import { TinyCodeRuntime } from "../pi/runtime.js";
import { PermissionManager, type PermissionMode } from "../permissions/manager.js";
import { HookBus } from "../features/hooks.js";
import { CheckpointStore } from "../features/checkpoint.js";
import { buildSystemPrompt } from "../features/project-memory.js";
import { loadConfig, parseModelRef } from "../config/loader.js";
import { SessionManager } from "../session/manager.js";
import { renderHistory } from "./history.js";
import { CostLedger } from "../cost/ledger.js";
import { formatCost } from "../cost/pricing.js";
import { recordUsage } from "../cost/recorder.js";
import { parseSessionChoice, readOneLine, renderSessionChoices } from "./session-choice.js";
import { loadOnboarding, markOnboardingSeen, needsOnboarding, onboardingText } from "../onboarding.js";
import { runRepl } from "./repl.js";
import { SkillRegistry, createLoadSkillTool } from "../skills/registry.js";
import { LazyMcpManager, readToolCache } from "../mcp/lazy.js";
import { mcpToolsFromCache } from "../mcp/adapter.js";
import { parseMcpServers } from "../mcp/schema.js";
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
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (argv.includes("--version") || argv.includes("-v")) {
    process.stdout.write(`minimal-pi-harness ${VERSION}\n`);
    return 0;
  }
  if (argv.includes("--list-models")) {
    const registry = new ModelRegistry();
    const available = await registry.models.getAvailable();
    process.stdout.write(
      available.length === 0
        ? "没有检测到已配置密钥的 provider。请设置对应环境变量。\n"
        : available.map((m) => `${m.provider}/${m.id}`).join("\n") + "\n",
    );
    return 0;
  }

  const projectRoot = process.cwd();
  // 会话存储放在 home，和 .gitignore 无关；MINIPI_HOME 便于测试重定向。
  const sessionsDir = process.env.MINIPI_HOME
    ? `${process.env.MINIPI_HOME}/sessions`
    : `${process.env.HOME ?? process.env.USERPROFILE ?? "."}/.minipi/sessions`;
  const sessionManager = new SessionManager(sessionsDir);
  // 费用台账与会话同目录；写入失败在 render 内吞掉，不影响 Agent 循环。
  const costLedger = new CostLedger(path.join(path.dirname(sessionsDir), "costs.jsonl"));

  if (argv.includes("--list-sessions")) {
    const lines = sessionManager.list().map((s) =>
      `${s.id}\t${s.modifiedAt}\t${s.messageCount} msgs\t${s.title ?? "(untitled)"}`,
    );
    process.stdout.write(lines.length ? `${lines.join("\n")}\n` : "还没有会话。\n");
    return 0;
  }

  const promptIndex = argv.findIndex((arg) => arg === "-p" || arg === "--print");
  // 无 -p 时进入交互 REPL；只有显式给 prompt 才是一次性模式。
  const prompt =
    promptIndex >= 0 && argv[promptIndex + 1]
      ? argv[promptIndex + 1]!
      : undefined;

  const planMode = argv.includes("--plan");
  const modeArg = argv.indexOf("--permission-mode");
  const showHooks = argv.includes("--hooks");

  // 配置优先级：CLI 参数 > 环境变量 > 配置文件 > 默认 mock。
  const loaded = loadConfig(projectRoot);
  for (const warning of loaded.warnings) process.stderr.write(`[config] ${warning}\n`);
  let config = loaded.config;

  const modelArg = argv.indexOf("--model");
  if (modelArg >= 0 && argv[modelArg + 1]) config = { ...config, ...parseModelRef(argv[modelArg + 1]!) };
  const baseUrlArg = argv.indexOf("--base-url");
  if (baseUrlArg >= 0 && argv[baseUrlArg + 1]) config = { ...config, baseUrl: argv[baseUrlArg + 1] };
  const wantMock = argv.includes("--mock") || config.provider?.toLowerCase() === "mock";
  const mode: PermissionMode = planMode
    ? "plan"
    : (modeArg >= 0 ? (argv[modeArg + 1] as PermissionMode) : (config.permissionMode ?? "ask"));

  const models = new ModelRegistry();
  models.setMaxOutputTokens(config.maxOutputTokens ?? 16_384);
  models.setRequestOptions(config.timeoutMs, config.maxRetries);

  let model;
  if (wantMock) {
    model = models.enableMock();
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
      {
        role: "assistant",
        content: [{ type: "text", text: "已完成只读巡检：项目包含 src、tests、docs 等目录。" }],
        stopReason: "stop",
        timestamp: Date.now(),
      },
    ] as never[]);
  } else if (config.provider?.toLowerCase() === "dashscope") {
    if (!config.baseUrl) {
      process.stderr.write("[config] dashscope 需要 baseUrl（--base-url、MINIPI_BASE_URL 或 config.json）\n");
      return 1;
    }
    if (!process.env.DASHSCOPE_API_KEY) {
      process.stderr.write("[config] 未检测到 DASHSCOPE_API_KEY 环境变量\n");
      return 1;
    }
    model = models.enableDashScope(config.baseUrl, config.model ?? "deepseek-v4.1-flash-1017");
  } else {
    try {
      model = await models.resolve(config);
    } catch (cause) {
      process.stderr.write(`[config] ${cause instanceof Error ? cause.message : String(cause)}\n`);
      return 1;
    }
  }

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

  // 技能渐进披露：索引进系统提示词，正文由 load_skill 按需加载。
  const skills = new SkillRegistry();
  skills.discover(projectRoot);
  const skillIndex = skills.summaryText();
  if (skills.size > 0) {
    process.stderr.write(`[skills] discovered ${skills.size}\n`);
  }

  // MCP 懒连接：启动阶段只读本地工具元数据缓存，不拉起 stdio 子进程。
  // 首次运行无缓存时才连接一次以建立缓存；工具在首次调用时按需连接。
  const mcpConfigs = parseMcpServers(config.mcpServers);
  const cachedMcpTools = readToolCache(mcpConfigs);
  const mcp = new LazyMcpManager(mcpConfigs, cachedMcpTools);
  const mcpCacheMissing = mcp.size > 0 && cachedMcpTools === null;
  if (mcpCacheMissing) {
    await mcp.connectAll(); // 首次运行：建立缓存，之后启动不再付这笔开销。
    mcp.refreshCachedTools(); // 让本次 Agent 也能注册到真实 MCP 工具。
  }
  if (mcp.size > 0) {
    const mode = mcpCacheMissing ? "已连接并建立缓存" : "缓存就绪（按需连接）";
    process.stderr.write(`[mcp] ${mcp.size} servers: ${mode}\n`);
  }

  if (argv.includes("--mcp")) {
    // --mcp 语义是查看真实状态，因此强制连接后展示。
    await mcp.connectAll();
    const statuses = mcp.statuses();
    for (const status of statuses) {
      const suffix = status.error ? ` (${status.error})` : "";
      process.stdout.write(`${status.status}\t${status.name}\t${status.toolCount} tools\t${status.command}${suffix}\n`);
    }
    // 退出码必须在 shutdown 前算：close() 会把 error 态覆盖成 closed。
    const hasError = statuses.some((s) => s.status === "error");
    await mcp.shutdown();
    return hasError ? 1 : 0;
  }

  // 会话生命周期：--continue 找当前目录最新会话，--session 指定 id，否则新建。
  let initialMessages: import("@earendil-works/pi-agent-core").AgentMessage[] = [];
  const sessionArgIndex = argv.indexOf("--session");
  let sessionId: string | undefined = sessionArgIndex >= 0 ? argv[sessionArgIndex + 1] : undefined;
  if (sessionId) {
    initialMessages = sessionManager.attach(sessionId).messages;
    process.stderr.write(`[session] attached ${sessionId} (${initialMessages.length} messages)\n`);
  } else if (argv.includes("--continue") || argv.includes("continue")) {
    // 排除空会话：启动后直接退出会留下只有 header 的会话。
    // 有多个候选时让用户选——静默挑"最近修改"常会选到无关的测试会话。
    const candidates = sessionManager.listForCwd(projectRoot);
    let chosen: string | undefined;
    if (candidates.length === 0) {
      process.stderr.write("[session] 当前目录没有可恢复的会话，已新建。\n");
      sessionId = sessionManager.start(projectRoot, config.model ?? "unknown");
    } else if (candidates.length === 1) {
      chosen = candidates[0]!.id;
    } else {
      for (const line of renderSessionChoices(candidates)) process.stdout.write(`${line}\n`);
      let picked: number | undefined;
      while (picked === undefined) {
        process.stdout.write("> ");
        const answer = await readOneLine();
        if (answer === null) break; // 输入关闭：取消恢复
        picked = parseSessionChoice(answer, candidates.length);
        if (picked === undefined) process.stdout.write("请输入有效序号。\n");
      }
      if (picked !== undefined) chosen = candidates[picked]!.id;
    }
    if (chosen) {
      initialMessages = sessionManager.attach(chosen).messages;
      // 必须把 sessionId 指向被恢复的会话，否则后续消息会写到新会话。
      sessionId = chosen;
      process.stderr.write(`[session] resumed ${chosen} (${initialMessages.length} messages)\n`);
    } else {
      // 用户取消选择（输入流关闭）：仍需一个有效会话承接后续消息。
      const id = sessionManager.start(projectRoot, config.model ?? "unknown");
      sessionId = id;
    }
  } else {
    // 必须赋值：费用台账、消息落盘都依赖 sessionId 指向这个新会话。
    sessionId = sessionManager.start(projectRoot, config.model ?? "unknown");
    process.stderr.write(`[session] new ${sessionId}\n`);
  }

  // 恢复会话时先把历史对话展示出来；新会话无历史，不输出任何内容。
  // 只在交互模式展示：一次性模式（-p）的 prompt 是新任务，不该混入历史。
  if (prompt === undefined && initialMessages.length > 0) {
    for (const line of renderHistory(initialMessages)) process.stdout.write(`${line}\n`);
  }

  const runtime = new TinyCodeRuntime({
    projectRoot,
    systemPrompt: buildSystemPrompt(
      "You are Minimal Pi Harness. Read before changing. Use tools to verify claims.",
      projectRoot,
      [
        ...(planMode ? ["PLAN MODE: read-only; describe steps, do not modify files."] : []),
        ...(skillIndex ? [
          "## Available skills (use load_skill to read full instructions when relevant)\n" + skillIndex,
        ] : []),
      ],
    ),
    model,
    streamFn: models.streamFn,
    tools: createPiTools(projectRoot, [
      ...(skills.size > 0 ? [createLoadSkillTool(skills)] : []),
      ...mcpToolsFromCache(mcp.allCachedTools(), mcp),
    ]),
    permissions,
    hooks,
    checkpoints,
    session: sessionManager,
    initialMessages,
    compactAboveTokens: config.context?.compactAboveTokens,
    keepRecentMessages: config.context?.keepRecentMessages,
    // LLM 摘要复用当前模型与请求参数；失败由 compactMessages 降级为占位摘要。
    summarizer: async (transcript: string) => {
      const answer = await models.models.completeSimple(
        model,
        {
          systemPrompt:
            "Summarize the earlier conversation for continuity. Preserve decisions, file paths, " +
            "tool outcomes and unresolved tasks. Be concise (under 300 words). Output only the summary.",
          messages: [{ role: "user", content: transcript, timestamp: Date.now() }],
        },
        {
          maxTokens: 512,
          ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
          ...(config.maxRetries !== undefined ? { maxRetries: config.maxRetries } : {}),
        },
      );
      const text = answer.content
        .filter((part): part is { type: "text"; text: string } => part.type === "text")
        .map((part) => part.text)
        .join("");
      if (answer.stopReason === "error") throw new Error(answer.errorMessage ?? "summary request failed");
      return text;
    },
    onCompaction: (result) => {
      const detail = result.llmGenerated
        ? `LLM summary of ${result.dropped} messages`
        : `placeholder summary of ${result.dropped} messages (${result.error ?? "LLM unavailable"})`;
      process.stderr.write(`[compact] ${detail}\n`);
    },
  });

  let currentModelLabel = wantMock ? "mock" : `${config.provider ?? "auto"}/${config.model ?? "default"}`;
  process.stderr.write(
    `[minipi] Pi Agent 持有循环 · mode=${mode} · model=${currentModelLabel}\n`,
  );

  // 报告对比：读两份 JSON 报告，输出差异。
  const compareArg = argv.indexOf("--compare");
  if (compareArg >= 0 && argv[compareArg + 1] && argv[compareArg + 2]) {
    const { compareReportsFromFile } = await import("../evaluation/cli.js");
    for (const line of compareReportsFromFile(argv[compareArg + 1]!, argv[compareArg + 2]!)) {
      process.stdout.write(`${line}\n`);
    }
    await mcp.shutdown();
    return 0;
  }

  // 数据集评估：每个 case 独立运行，输出报告 JSON。
  const evalArg = argv.indexOf("--eval");
  if (evalArg >= 0 && argv[evalArg + 1]) {
    const { runEval } = await import("../evaluation/cli.js");
    const versionArg = argv.indexOf("--eval-version");
    const outArg = argv.indexOf("--eval-out");
    const version = versionArg >= 0 && argv[versionArg + 1] ? argv[versionArg + 1]! : "default";
    const report = await runEval(argv[evalArg + 1]!, version, {
      runtime,
      session: sessionManager,
      output: (line) => process.stdout.write(`${line}\n`),
    });
    const json = JSON.stringify(report, null, 2);
    if (outArg >= 0 && argv[outArg + 1]) {
      fs.writeFileSync(argv[outArg + 1]!, `${json}\n`, "utf8");
      process.stderr.write(`[eval] report written to ${argv[outArg + 1]}\n`);
    } else {
      process.stdout.write(`${json}\n`);
    }
    await mcp.shutdown();
    return report.passRate === 1 ? 0 : 1;
  }

  const render = createRender(costLedger, () => sessionId, () => currentModelLabel);

  // 一次性模式（-p）：跑完即退出，保持原有行为。
  if (prompt !== undefined) {
    runtime.subscribe((event: AgentEvent) => render(event));
    const outcome = await runtime.prompt(prompt);
    await mcp.shutdown();
    process.stdout.write(`\n[${outcome.status}] ${outcome.eventCount} product events\n`);
    return outcome.status === "completed" ? 0 : 1;
  }

  // 首次引导：只在 TTY + 交互模式展示，不污染管道/自动化输出。
  // 状态写入失败被吞掉，因此不会因 home 只读而阻断启动。
  if (process.stdin.isTTY && process.stdout.isTTY && needsOnboarding(loadOnboarding())) {
    process.stdout.write(onboardingText(currentModelLabel));
    markOnboardingSeen();
  }

  // 斜杠命令依赖：TUI 与原 REPL 共用同一套业务逻辑。
  const slashDeps: import("./slash.js").SlashDeps = {
      get sessionId() { return sessionId; },
      get model() { return currentModelLabel; },
      sessions: sessionManager.list(),
      skills: skills.list().map((s) => s.name),
      mcpStatuses: mcp.statuses().map((s) => `${s.status}\t${s.name}\t${s.toolCount} tools`),
      planMode,
      permissionMode: mode,
      startNewSession: () => {
        const id = sessionManager.start(projectRoot, currentModelLabel);
        sessionId = id;
        return id;
      },
      resetContext: () => runtime.agent.reset(),
      attachSession: (id: string) => {
        const loaded = sessionManager.attach(id).messages;
        sessionId = id;
        runtime.agent.reset();
        runtime.agent.state.messages = loaded;
        return loaded.length;
      },
      resumeLatest: () => {
        // 排除当前会话：否则 /new 后 /continue 会接回刚建的空会话。
        const found = sessionManager.previousForCwd(projectRoot, sessionId);
        if (!found) return undefined;
        const loaded = sessionManager.attach(found).messages;
        sessionId = found;
        runtime.agent.reset();
        runtime.agent.state.messages = loaded;
        return { id: found, count: loaded.length };
      },
      historyOf: (id: string) => sessionManager.attach(id).messages,
      costSummary: (sessionId?: string) => costLedger.summary(sessionId),
      recentCosts: (limit?: number) => costLedger.recent(limit),
      availableModels: () => [currentModelLabel],
      switchModel: async (ref: string) => {
        const parsed = parseModelRef(ref);
        const next = await models.resolve(parsed);
        runtime.setModel(next);
        currentModelLabel = `${parsed.provider ?? "auto"}/${parsed.model ?? "default"}`;
      },
      compact: () => runtime.compactNow(),
      readEvents: () => sessionManager.readEvents(),
      contextSnapshot: () => {
        const events = sessionManager.readEvents();
        const usage = accumulateUsage(events);
        return {
          messageCount: runtime.messageCount,
          inputTokens: usage.input,
          outputTokens: usage.output,
          cacheReadTokens: usage.cacheRead,
          cacheWriteTokens: usage.cacheWrite,
          compactAboveTokens: config.context?.compactAboveTokens ?? DEFAULT_COMPACT_THRESHOLD,
          skillCount: skills.size,
          mcpServerCount: mcp.statuses().length,
          toolCount: createBuiltinTools().length,
        };
      },
  };

  // TUI 模式：全屏渲染，事件驱动重绘。需真实 TTY，否则退回原 REPL。
  if (argv.includes("--tui") && process.stdin.isTTY && process.stdout.isTTY) {
    const { runTui } = await import("../tui/run-tui.js");
    await runTui({
      runtime,
      slash: slashDeps,
      model: currentModelLabel,
      mode,
      setMode: (next) => permissions.setMode(next),
      initialMessages,
      onExit: () => { void mcp.shutdown(); },
      // 与 REPL 共用同一条账务链路：TUI 不走 render()，费用必须显式落盘。
      onEventPersist: (event) => {
        recordUsage(event, {
          ledger: costLedger,
          getSessionId: () => sessionId,
          getModel: () => currentModelLabel,
        });
      },
    });
    await mcp.shutdown();
    return 0;
  }

  // 交互模式：同一个 runtime 反复 prompt，上下文跨轮延续。
  await runRepl({
    runtime,
    render,
    slash: slashDeps,
  });
  await mcp.shutdown();
  return 0;
}

/**
 * 构造事件渲染器。
 *
 * 费用在 usage_reported 到达时计算并落台账；台账写入失败被吞掉，
 * 与事件落盘的容错策略一致——账务问题不应中断 Agent 循环。
 *
 * @param ledger      费用台账。
 * @param getSessionId 当前会话 id 读取器。
 * @param getModel     当前模型标识读取器。
 * @returns 事件渲染函数。
 */
function createRender(
  ledger: CostLedger,
  getSessionId: () => string | undefined,
  getModel: () => string,
): (event: AgentEvent) => void {
  return (event: AgentEvent): void => {
  switch (event.type) {
    case "message_delta":
      process.stdout.write(event.delta);
      break;
    case "tool_approved":
      // 授权事实单独一行；它不代表工具已执行或成功。
      process.stdout.write(`  ↳ approved(${event.mode}) ${event.name}\n`);
      break;
    case "tool_rejected":
      process.stdout.write(`  ↳ rejected(${event.source}) ${event.name}: ${event.reason}\n`);
      break;
    case "tool_start":
      process.stdout.write(`\n● ${event.name} ${JSON.stringify(event.args)}\n`);
      break;
    case "tool_end": {
      const first = event.result.content.split("\n")[0] ?? "";
      process.stdout.write(`  ${event.result.isError ? "✗" : "✓"} ${first}\n`);
      break;
    }
    case "notice":
      process.stderr.write(`[notice:${event.level}] ${event.message}\n`);
      break;
    case "usage_reported": {
      // token 是真实模型返回值；mock 模式下为 0，属预期。
      const breakdown = recordUsage(event, { ledger, getSessionId, getModel })!;
      const cacheNote = event.usage.cacheReadTokens !== undefined
        ? ` cache=${event.usage.cacheReadTokens}` : "";
      const costText = breakdown.unpriced
        ? "cost=未定价"
        : `cost=¥${formatCost(breakdown.totalCost)} (${breakdown.tier})`;
      process.stderr.write(
        `[usage] in=${event.usage.inputTokens} out=${event.usage.outputTokens}${cacheNote} ` +
        `tools=${event.toolCalls} ${event.durationMs}ms ${costText}\n`,
      );
      break;
    }
    case "run_end":
      process.stdout.write("\n");
      break;
    default:
      break;
  }
  };
}

main()
  .then((code) => process.exit(code))
  .catch((cause: unknown) => {
    process.stderr.write(`${cause instanceof Error ? cause.stack : String(cause)}\n`);
    process.exit(1);
  });
