// 真实性能基准：用真实模型跑 N 次一次性任务，采集延迟与内存。
// 用法：node scripts/benchmark.mjs [次数]
// 要求：DASHSCOPE_API_KEY 已设置，.minipi/config.json 指向真实模型。
// 输出：test-artifacts/BENCHMARK.txt（可复现证据）
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const runs = Number(process.argv[2] ?? 3);
const root = process.cwd();
const home = path.join(root, "test-artifacts", "benchmark-home");
fs.mkdirSync(home, { recursive: true });

const results = [];
const prompt = '只回复"收到"两个字。';

for (let i = 0; i < runs; i++) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, ["dist/cli/index.js", "-p", prompt], {
    cwd: root,
    env: { ...process.env, MINIPI_HOME: home },
    encoding: "utf8",
    timeout: 120_000,
  });
  const elapsed = Math.round(performance.now() - t0);
  const output = (r.stdout ?? "") + (r.stderr ?? "");
  const usage = output.match(/\[usage\][^\n]*/)?.[0] ?? "";
  results.push({
    run: i + 1,
    exitCode: r.status,
    elapsedMs: elapsed,
    usage,
    hasAnswer: output.includes("收到"),
  });
  process.stderr.write(`run ${i + 1}: ${elapsed}ms exit=${r.status}\n`);
}

const ok = results.filter((r) => r.exitCode === 0 && r.hasAnswer);
const times = ok.map((r) => r.elapsedMs).sort((a, b) => a - b);
const median = times.length ? times[Math.floor(times.length / 2)] : 0;
const report = [
  "=== 真实模型性能基准 ===",
  `时间: ${new Date().toISOString()}`,
  `模型配置: .minipi/config.json（密钥来自环境变量，不写入文件）`,
  `样本数: ${runs}，成功: ${ok.length}`,
  "",
  ...results.map((r) => `run ${r.run}: exit=${r.exitCode} ${r.elapsedMs}ms answer=${r.hasAnswer} ${r.usage}`),
  "",
  `成功样本中位数: ${median}ms`,
  `最快: ${times[0] ?? 0}ms  最慢: ${times[times.length - 1] ?? 0}ms`,
  "",
  "说明：耗时包含 Node 启动 + 配置加载 + MCP（首次建缓存或命中缓存）+ 真实模型往返；",
  "      MCP 懒连接后，仅首次运行付连接开销，后续只读缓存；",
  "      这是端到端用户感知延迟，不是单次 API 延迟。",
  "",
].join("\n");

fs.writeFileSync("test-artifacts/BENCHMARK.txt", report, "utf8");
process.stdout.write(report);
