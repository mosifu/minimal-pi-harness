import fs from "node:fs";
import path from "node:path";
import type { McpServerInput } from "./schema.js";
import { McpManager, type McpServerStatus } from "./manager.js";
import type { McpCallResult, McpToolInfo } from "./client.js";
import { homeDir } from "../onboarding.js";

/** 缓存文件版本；格式变化时递增，旧缓存自动失效。 */
const CACHE_VERSION = 1;
const CACHE_FILE = "mcp-tools-cache.json";

/** 一台服务器的缓存入口。 */
interface CachedServer {
  /** 配置指纹，command+args+cwd 的 JSON。 */
  fingerprint: string;
  /** 上次枚举到的工具元数据。 */
  tools: McpToolInfo[];
}

/** 缓存文件结构。 */
interface CacheFile {
  version: number;
  servers: Record<string, CachedServer>;
}

/** 由配置生成指纹；env 变化不影响工具列表，故不纳入。 */
export function fingerprintOf(input: McpServerInput): string {
  return JSON.stringify({ command: input.command, args: input.args ?? [], cwd: input.cwd ?? "" });
}

/**
 * 读取工具元数据缓存。
 *
 * 坏文件、版本不符、指纹变化、任一服务器工具列表为空都返回 null，
 * 让调用方回退到连接枚举。空列表意味着写入时尚未连接，不能冒充完整缓存。
 * 缓存是性能优化，绝不能因为缓存残缺影响功能。
 *
 * @param configs MCP 服务器配置。
 * @param dir     home 目录；省略时用默认。
 * @returns 每服务器的工具元数据；无有效缓存返回 null。
 */
export function readToolCache(
  configs: Record<string, McpServerInput>,
  dir: string = homeDir(),
): Record<string, McpToolInfo[]> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, CACHE_FILE), "utf8")) as CacheFile;
    if (parsed.version !== CACHE_VERSION) return null;
    const result: Record<string, McpToolInfo[]> = {};
    for (const [name, input] of Object.entries(configs)) {
      const entry = parsed.servers[name];
      if (!entry || entry.fingerprint !== fingerprintOf(input)) return null;
      // 空列表不代表"该服务器确实没有工具"，而是它被写入时尚未连接。
      // 若当成命中，启动会跳过 connectAll，这台服务器的工具将永不注册。
      // 整体返回 null 触发全量连接补齐，宁可多连一次也不错过工具。
      if (entry.tools.length === 0) return null;
      result[name] = entry.tools;
    }
    return result;
  } catch {
    return null;
  }
}

/**
 * 写入工具元数据缓存。
 *
 * 写入失败被吞掉：缓存失效只影响下次启动速度，不影响功能。
 *
 * @param configs MCP 服务器配置。
 * @param tools   每服务器工具元数据。
 * @param dir     home 目录；省略时用默认。
 */
export function writeToolCache(
  configs: Record<string, McpServerInput>,
  tools: Record<string, McpToolInfo[]>,
  dir: string = homeDir(),
): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const cache: CacheFile = {
      version: CACHE_VERSION,
      servers: Object.fromEntries(
        Object.entries(configs).map(([name, input]) => [
          name,
          { fingerprint: fingerprintOf(input), tools: tools[name] ?? [] },
        ]),
      ),
    };
    fs.writeFileSync(path.join(dir, CACHE_FILE), `${JSON.stringify(cache, null, 2)}\n`, "utf8");
  } catch {
    // 缓存写入失败不影响功能。
  }
}

/** 按需连接的 MCP 管理器。 */
export class LazyMcpManager {
  private readonly manager: McpManager;
  private readonly connecting = new Map<string, Promise<void>>();
  private readonly cachedTools: Record<string, McpToolInfo[]>;

  constructor(
    private readonly configs: Record<string, McpServerInput>,
    cachedTools: Record<string, McpToolInfo[]> | null = null,
  ) {
    this.manager = new McpManager(configs);
    this.cachedTools = cachedTools ?? {};
  }

  /** 首次连接后把真实工具列表同步到内存缓存，供本次 Agent 注册使用。 */
  refreshCachedTools(): void {
    for (const serverName of Object.keys(this.configs)) {
      const tools = this.manager.toolsOf(serverName);
      if (tools.length > 0) this.cachedTools[serverName] = tools;
    }
  }

  get size(): number {
    return this.manager.size;
  }

  /** 启动时可见的工具元数据（来自缓存，未连接也有）。 */
  toolsOf(serverName: string): McpToolInfo[] {
    return this.cachedTools[serverName] ?? this.manager.toolsOf(serverName);
  }

  /** 所有服务器的缓存工具，供适配器在连接前注册。 */
  allCachedTools(): Record<string, McpToolInfo[]> {
    return { ...this.cachedTools };
  }

  /** 状态快照；未连接时以 idle 呈现，不触发网络。 */
  statuses(): McpServerStatus[] {
    return this.manager.statuses();
  }

  /**
   * 确保指定服务器已连接；并发调用共享同一个 Promise。
   *
   * @param serverName 服务器名。
   * @returns 连接结果；失败时状态为 error，不抛出。
   */
  async ensureConnected(serverName: string): Promise<boolean> {
    if (this.manager.statuses().find((s) => s.name === serverName)?.status === "connected") {
      return true;
    }
    let pending = this.connecting.get(serverName);
    if (!pending) {
      // 直接调用单台连接，不触发其它服务器——这是懒连接的核心。
      pending = this.connectOne(serverName);
      this.connecting.set(serverName, pending);
    }
    await pending;
    return this.manager.statuses().find((s) => s.name === serverName)?.status === "connected";
  }

  /** 连接单台服务器并刷新磁盘缓存。 */
  private async connectOne(serverName: string): Promise<void> {
    const connected = await this.manager.ensureServerConnected(serverName);
    if (connected) {
      // 连接后拿到真实工具列表，写磁盘缓存供下次启动使用。
      writeToolCache(this.configs, { [serverName]: this.manager.toolsOf(serverName) });
    }
  }

  /** 显式连接全部服务器（--mcp 与工具首次调用之外的场景）。 */
  async connectAll(): Promise<void> {
    await Promise.all(Object.keys(this.configs).map((name) => this.ensureConnected(name)));
  }

  /**
   * 委托工具调用；未连接时先按需连接。
   *
   * @throws 服务器名未知时抛错。
   */
  async callTool(serverName: string, toolName: string, args: Record<string, unknown>): Promise<McpCallResult> {
    const ok = await this.ensureConnected(serverName);
    if (!ok) {
      const status = this.manager.statuses().find((s) => s.name === serverName);
      return { text: `MCP server "${serverName}" unavailable: ${status?.error ?? status?.status}`, isError: true };
    }
    return this.manager.callTool(serverName, toolName, args);
  }

  /** 关闭全部连接。 */
  async shutdown(): Promise<void> {
    await this.manager.shutdown();
  }
}
