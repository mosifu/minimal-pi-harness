// QA-R6: 用【真实模型】+ 伪 TTY 流驱动真实 TUI，禁止 mock。
// 密钥来自环境变量 DASHSCOPE_API_KEY；配置来自 .minipi/config.json。
import { PassThrough } from "node:stream";
import fs from "node:fs";
import path from "node:path";
import { runTui } from "../dist/tui/run-tui.js";
import { TinyCodeRuntime } from "../dist/pi/runtime.js";
import { ModelRegistry } from "../dist/model/registry.js";
import { CostLedger } from "../dist/cost/ledger.js";
import { recordUsage } from "../dist/cost/recorder.js";
import { PermissionManager } from "../dist/permissions/manager.js";
import { HookBus } from "../dist/features/hooks.js";
import { CheckpointStore } from "../dist/features/checkpoint.js";
import { loadConfig } from "../dist/config/loader.js";

const out = [];
const log = (s) => { out.push(s); process.stderr.write(s + "\n"); };

const stdout = new PassThrough();
const stderr = new PassThrough();
const stdin = new PassThrough();
stdout.columns = 120;
stdout.rows = 30;
stdout.isTTY = true;
stderr.isTTY = true;
stdin.isTTY = true;
stdin.setRawMode = () => {};
stdin.resume();
let screen = "";
stdout.on("data", (chunk) => { screen += chunk.toString(); });
stderr.on("data", () => {});

const home = path.join(process.cwd(), "test-artifacts", "qa-r6-real-tty");
fs.mkdirSync(home, { recursive: true });
const ledger = new CostLedger(path.join(home, "costs.jsonl"));
let exited = false;

const slash = {
  sessionId: "real-tty-test", model: "real", sessions: [], skills: [], mcpStatuses: [],
  planMode: false, permissionMode: "ask",
  startNewSession: () => "real-tty-test", resetContext: () => {}, attachSession: () => 0,
  resumeLatest: () => undefined, historyOf: () => [], availableModels: () => ["real"],
  switchModel: async () => {}, compact: async () => false, readEvents: () => [],
  costSummary: (id) => ledger.summary(id), recentCosts: () => ledger.recent(),
  requestExit: () => { exited = true; },
};

// 真实模型装配：只读配置，不启用 mock
const cfg = loadConfig(process.cwd()).config;
const models = new ModelRegistry();
const model = models.enableDashScope(cfg.baseUrl, cfg.model);
models.setRequestOptions(cfg.timeoutMs, cfg.maxRetries);
log("MODEL=" + cfg.provider + "/" + cfg.model);

const runtime = new TinyCodeRuntime({
  projectRoot: process.cwd(),
  streamFn: models.streamFn,
  systemPrompt: "你是测试助手。用户会要求你只回复'收到'两个字，请严格照做。",
  model,
  tools: [],
  permissions: new PermissionManager(process.cwd(), "ask"),
  hooks: new HookBus(),
  checkpoints: new CheckpointStore(process.cwd()),
});

runtime.subscribe((e) => {
  if (e.type === "message_delta") log("EVENT_DELTA=" + JSON.stringify(e.delta));
  if (e.type === "usage_reported") log("EVENT_USAGE=" + JSON.stringify(e.usage));
  if (e.type === "run_end") log("EVENT_RUN_END=" + e.status);
});

// 真实用户输入，不编造回答
setTimeout(() => {
  stdin.write("只回复：收到");
  setTimeout(() => stdin.write("\r"), 80);
}, 500);
setTimeout(() => {
  stdin.write("/exit");
  setTimeout(() => stdin.write("\r"), 80);
}, 20000);

const timer = setTimeout(() => {
  log("TIMEOUT");
  fs.writeFileSync("test-artifacts/EV-R6-REAL-TTY.txt", out.join("\n") + "\n" + screen + "\n");
  process.exit(2);
}, 40000);

try {
  await runTui({
    runtime, slash, model: cfg.provider + "/" + cfg.model, mode: "ask", initialMessages: [],
    onExit: () => { exited = true; },
    streams: { stdout, stdin, stderr },
    onEventPersist: (e) => recordUsage(e, {
      ledger, getSessionId: () => "real-tty-test",
      getModel: () => cfg.provider + "/" + cfg.model,
    }),
  });
  const ansi = new RegExp(String.fromCharCode(27) + "\\[[0-9;?]*[a-zA-Z]", "g");
  const clean = screen.replace(ansi, "");
  log("TUI_RETURNED exited=" + exited);
  log("NO_HISTORY_PLACEHOLDER=" + !clean.includes("没有可展示的对话文本"));
  log("HAS_REAL_ANSWER=" + clean.includes("收到"));
  // 状态栏用 ¥ 符号显示费用（Claude Code 风格，不再写 "fee" 字样）。
  log("HAS_FEE=" + /¥\d+\.\d{6}/.test(clean));
  log("LEDGER_RECORDS=" + ledger.load().length);
} catch (e) {
  log("ERROR: " + (e?.stack || String(e)));
}

clearTimeout(timer);
fs.writeFileSync("test-artifacts/EV-R6-REAL-TTY.txt", out.join("\n") + "\n" + screen + "\n");
process.exit(0);
