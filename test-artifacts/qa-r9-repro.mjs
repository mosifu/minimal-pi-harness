// R9 缺陷复现：多服务器懒连接时，连接 A 是否把 B 的空工具列表写入缓存。
// 只调用真实编译产物，不修改业务源码。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeToolCache, readToolCache } from "../dist/mcp/lazy.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qa-r9-repro-"));
const configs = {
  serverA: { command: "node", args: ["a.mjs"] },
  serverB: { command: "node", args: ["b.mjs"] },
};
const toolA = [{ name: "tool_from_A", description: "A", inputSchema: { type: "object" } }];

// 模拟 connectOne("serverA")：只传单台 tools，但传全量 configs（与 lazy.ts:157 一致）。
writeToolCache(configs, { serverA: toolA }, dir);
const raw = JSON.parse(fs.readFileSync(path.join(dir, "mcp-tools-cache.json"), "utf8"));
console.log("=== 写缓存后磁盘内容 ===");
console.log(JSON.stringify(raw, null, 2));
console.log("serverA tools:", raw.servers.serverA.tools.length);
console.log("serverB tools:", raw.servers.serverB.tools.length, "(未连接却写入了缓存条目)");

// 模拟下次启动 readToolCache：全量 configs 指纹都匹配，返回缓存（含 B 的空列表）。
const loaded = readToolCache(configs, dir);
console.log("=== 下次启动 readToolCache 结果 ===");
console.log("loaded non-null:", loaded !== null);
console.log("loaded serverA tools:", loaded?.serverA?.length);
console.log("loaded serverB tools:", loaded?.serverB?.length, "(空 → 该服务器的工具不会注册给 Agent)");

fs.rmSync(dir, { recursive: true, force: true });
