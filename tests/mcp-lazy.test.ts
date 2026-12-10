import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpServerInput } from "../src/mcp/schema.js";
import type { McpToolInfo } from "../src/mcp/client.js";
import {
  LazyMcpManager,
  fingerprintOf,
  readToolCache,
  writeToolCache,
} from "../src/mcp/lazy.js";

const configs: Record<string, McpServerInput> = {
  "test-mcp": { command: "node", args: ["server.mjs"], timeoutMs: 1000 },
};
const tools: McpToolInfo[] = [{ name: "echo", description: "回声", inputSchema: { type: "object" } }];

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "minipi-mcp-lazy-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("MCP 工具元数据缓存", () => {
  it("缓存写入后可读取，且工具元数据一致", () => {
    writeToolCache(configs, { "test-mcp": tools }, dir);
    expect(readToolCache(configs, dir)).toEqual({ "test-mcp": tools });
  });

  it("无缓存文件时返回 null", () => {
    expect(readToolCache(configs, dir)).toBeNull();
  });

  it("配置变更（args 不同）时缓存失效", () => {
    writeToolCache(configs, { "test-mcp": tools }, dir);
    const changed = { "test-mcp": { ...configs["test-mcp"]!, args: ["other.mjs"] } };
    expect(readToolCache(changed, dir)).toBeNull();
  });

  it("坏 JSON 视为无缓存，不让启动失败", () => {
    fs.writeFileSync(path.join(dir, "mcp-tools-cache.json"), "{broken", "utf8");
    expect(readToolCache(configs, dir)).toBeNull();
  });

  it("指纹只含 command/args/cwd，env 变化不误失效", () => {
    const a = fingerprintOf({ command: "node", args: ["s.mjs"], env: { A: "1" } });
    const b = fingerprintOf({ command: "node", args: ["s.mjs"], env: { A: "2" } });
    expect(a).toBe(b);
  });

  // BUG-R9-001：一台有工具、一台空列表的残缺缓存不能冒充完整缓存。
  // 若被当成命中，启动会跳过 connectAll，未连接服务器的工具永远无法注册。
  it("任一服务器缓存工具为空时整体失效，回退到全量连接补齐", () => {
    const two = {
      serverA: { command: "node", args: ["a.mjs"] },
      serverB: { command: "node", args: ["b.mjs"] },
    };
    // 模拟 connectOne 只写了 A 的真实工具、B 留下空列表的残缺缓存。
    writeToolCache(two, { serverA: tools }, dir);
    expect(readToolCache(two, dir)).toBeNull();
  });

  it("双服务器均有工具时缓存可正常读取", () => {
    const two = {
      serverA: { command: "node", args: ["a.mjs"] },
      serverB: { command: "node", args: ["b.mjs"] },
    };
    const toolB: McpToolInfo[] = [{ name: "bee", description: "B", inputSchema: { type: "object" } }];
    writeToolCache(two, { serverA: tools, serverB: toolB }, dir);
    expect(readToolCache(two, dir)).toEqual({ serverA: tools, serverB: toolB });
  });
});

describe("LazyMcpManager", () => {
  it("构造与 statuses 不触发子进程连接", () => {
    const mgr = new LazyMcpManager(configs, { "test-mcp": tools });
    expect(mgr.size).toBe(1);
    expect(mgr.statuses()[0]!.status).toBe("idle");
    // 未连接但缓存的工具可见，供 Agent 注册。
    expect(mgr.toolsOf("test-mcp")).toEqual(tools);
    expect(mgr.allCachedTools()).toEqual({ "test-mcp": tools });
  });

  it("调用不存在的服务器返回明确错误，不抛异常", async () => {
    const mgr = new LazyMcpManager(configs, { "test-mcp": tools });
    const result = await mgr.callTool("missing", "echo", {});
    expect(result.isError).toBe(true);
    expect(result.text).toContain("unavailable");
  });

  it("连接失败时工具调用降级为 isError 文本", async () => {
    // 指向不存在的可执行文件，触发连接失败；不依赖真实 server。
    const bad: Record<string, McpServerInput> = {
      bad: { command: "__nonexistent_binary__", args: [], timeoutMs: 200 },
    };
    const mgr = new LazyMcpManager(bad, {});
    expect(await mgr.ensureConnected("bad")).toBe(false);
    const result = await mgr.callTool("bad", "x", {});
    expect(result.isError).toBe(true);
    expect(result.text).toContain("unavailable");
  });
});
