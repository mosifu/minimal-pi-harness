#!/usr/bin/env node
/**
 * 可复现的项目演示：一条命令跑完整个 harness 链路。
 *
 * 不需要 API key——用 mock provider。演示内容：
 *   1. 一次性 prompt 跑出一次真实 run（事件落盘）
 *   2. --continue 恢复会话，用斜杠命令观察 trace / metrics / sessions
 *   3. 打印事件文件与原始事件，证明数据来自真实落盘而非硬编码
 *
 * 用法：node demo/run-demo.mjs
 * 前置：npm run build
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const cli = path.join(root, "dist", "cli", "index.js");

if (!fs.existsSync(cli)) {
  console.error("缺少构建产物，请先运行 npm run build");
  process.exit(1);
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), "minipi-demo-"));
const env = { ...process.env, MINIPI_HOME: home };

/** 运行 CLI 并返回合并输出。 */
function run(args, input = "") {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    env,
    input,
    encoding: "utf8",
    timeout: 60_000,
  });
  return `${result.stdout ?? ""}${result.stderr ?? ""}`;
}

/** 打印一个演示分段标题。 */
function section(n, title, note) {
  console.log(`\n${"=".repeat(64)}`);
  console.log(`[${n}] ${title}`);
  console.log("=".repeat(64));
  console.log(note);
}

try {
  section(1, "创建会话并执行一次任务", "mock provider，无网络依赖。事件同步落盘到独立 JSONL。");
  console.log(run(["--mock"], "说收到\n").trim());

  section(2, "恢复会话并观察执行链路", "--continue 复用同一会话；/trace 回放事件，含相对时间与工具参数。");
  console.log(run(["--mock", "--continue"], "/trace\n/exit\n").trim());

  section(3, "查看运行指标", "/metrics 从事件日志计算成功率、token、耗时、工具分布。");
  console.log(run(["--mock", "--continue"], "/metrics\n/exit\n").trim());

  section(4, "会话列表", "/sessions 列出已保存会话。");
  console.log(run(["--mock", "--continue"], "/sessions\n/exit\n").trim());

  section(5, "验证落盘数据", "直接读取事件文件，证明上面所有输出都来自真实事件。");
  const sessionsDir = path.join(home, "sessions");
  const eventFile = fs.readdirSync(sessionsDir).find((f) => f.endsWith(".events.jsonl"));
  if (!eventFile) {
    console.log("未找到事件文件");
  } else {
    const events = fs.readFileSync(path.join(sessionsDir, eventFile), "utf8")
      .trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    console.log(`事件文件: ${eventFile}`);
    console.log(`事件条数: ${events.length}`);
    console.log(`runId: ${events[0]?.runId}`);
    console.log(`类型序列: ${events.map((e) => e.type).join(" → ")}`);
    console.log(`首条 parentEventId: ${events[0]?.parentEventId ?? "(无父，run 级事件)"}`);
  }

  console.log("\n演示完成。临时会话目录:", home);
} finally {
  // 不自动删除：面试官可检查原始事件文件。
}
