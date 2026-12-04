import { describe, expect, it, afterAll } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpManager } from "../src/mcp/manager.js";
import { mcpToolsToAgentTools } from "../src/mcp/adapter.js";
import { parseMcpServers } from "../src/mcp/schema.js";

const serverScript = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/mock-mcp/server.mjs",
);

const manager = new McpManager({
  "test-mcp": { command: process.execPath, args: [serverScript], timeoutMs: 15_000 },
});

afterAll(async () => {
  await manager.shutdown();
});

const ctx = { projectRoot: process.cwd(), signal: new AbortController().signal };

describe("MCP stdio 集成", () => {
  it("连接、枚举工具并上报状态", async () => {
    await manager.startAll();
    const statuses = manager.statuses();
    expect(statuses).toHaveLength(1);
    expect(statuses[0]!.status).toBe("connected");
    expect(statuses[0]!.toolCount).toBe(2);
    expect(statuses[0]!.command).toBe(process.execPath);
    expect(manager.toolsOf("test-mcp").map((t) => t.name).sort()).toEqual(["echo", "fail"]);
  }, 30_000);

  it("适配成统一工具并消解命名冲突", async () => {
    await manager.startAll();
    // 模拟内置工具占用 echo 这个名字
    const tools = mcpToolsToAgentTools(manager, new Set(["echo"]));
    expect(tools.map((t) => t.name).sort()).toEqual(["fail", "test-mcp_echo"]);
    expect(tools.every((t) => t.readOnly === false)).toBe(true);
  });

  it("通过适配器调用工具并映射结果", async () => {
    await manager.startAll();
    const tools = mcpToolsToAgentTools(manager, new Set(["echo"]));
    const echoTool = tools.find((t) => t.name === "test-mcp_echo")!;
    const result = await echoTool.execute({ text: "hello world" }, ctx);
    expect(result.content).toContain("echo:hello world");
    expect((result.details as { mcpServer: string }).mcpServer).toBe("test-mcp");
    expect(result.isError).toBe(false);
  }, 30_000);

  it("透传失败工具的 isError 语义", async () => {
    await manager.startAll();
    const tools = mcpToolsToAgentTools(manager, new Set());
    const failTool = tools.find((t) => t.name === "fail")!;
    const result = await failTool.execute({}, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toBe("boom");
  }, 30_000);

  it("不可达服务器降级为 error 态，不拖垮启动", async () => {
    const broken = new McpManager({
      bad: { command: "definitely-not-a-real-binary-xyz", args: [], timeoutMs: 2_000 },
    });
    await broken.startAll();
    const status = broken.statuses()[0]!;
    expect(status.status).toBe("error");
    expect(status.error).toBeTruthy();
    // 坏服务器的工具不会进适配器
    expect(mcpToolsToAgentTools(broken, new Set())).toHaveLength(0);
    await broken.shutdown();
  }, 20_000);

  it("shutdown 后所有客户端进入 closed 态", async () => {
    const local = new McpManager({
      "test-mcp-local": { command: process.execPath, args: [serverScript], timeoutMs: 15_000 },
    });
    await local.startAll();
    expect(local.size).toBe(1);
    await local.shutdown();
    expect(local.statuses()[0]!.status).toBe("closed");
  }, 30_000);
});

describe("MCP 配置校验", () => {
  it("补默认值并拒绝非法超时", () => {
    const parsed = parseMcpServers({ demo: { command: "node" } });
    expect(parsed.demo.args).toEqual([]);
    expect(parsed.demo.timeoutMs).toBe(10_000);

    expect(() => parseMcpServers({ demo: { command: "node", timeoutMs: 200_000 } })).toThrow();
    expect(() => parseMcpServers({ demo: { command: "" } })).toThrow();
  });

  it("无配置时返回空 record", () => {
    expect(parseMcpServers(undefined)).toEqual({});
    expect(parseMcpServers(null)).toEqual({});
  });
});
