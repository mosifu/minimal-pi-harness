import { McpClient, type McpConnectionState, type McpCallResult, type McpToolInfo } from "./client.js";
import { mcpServerSchema, type McpServerInput } from "./schema.js";

/** 单台服务器的状态快照，供 CLI 输出。 */
export interface McpServerStatus {
  name: string;
  status: McpConnectionState;
  toolCount: number;
  error?: string;
  command: string;
}

/**
 * McpManager：持有全部 MCP 客户端并并行编排。
 *
 * Flow: 构造客户端 → startAll 并行连接并缓存工具 → statuses 查询 → shutdown 并行关闭。
 * 故障隔离：client.connect() 内部消化异常，故 Promise.all 不会因单台服务器失败而整体 reject。
 */
export class McpManager {
  private readonly clients = new Map<string, McpClient>();
  private readonly toolCache = new Map<string, McpToolInfo[]>();
  private readonly configs = new Map<string, import("./schema.js").McpServerConfig>();
  /** 单台连接的并发去重；懒连接下避免重复握手。 */
  private readonly connecting = new Map<string, Promise<void>>();

  constructor(servers: Record<string, McpServerInput>) {
    for (const [name, input] of Object.entries(servers)) {
      const config = mcpServerSchema.parse(input);
      this.clients.set(name, new McpClient(name, config));
      this.configs.set(name, config);
    }
  }

  get size(): number {
    return this.clients.size;
  }

  /**
   * 并行连接全部服务器；故障被记录，从不抛出。
   *
   * 副作用：拉起子进程、填充工具缓存。
   */
  async startAll(): Promise<void> {
    await Promise.all(
      [...this.clients.values()].map(async (client) => {
        await client.connect();
        if (client.status === "connected") {
          this.toolCache.set(client.serverName, await client.listTools());
        }
      }),
    );
  }

  /** 只读状态快照；不触发任何网络或子进程操作。 */
  statuses(): McpServerStatus[] {
    return [...this.clients.values()].map((client) => ({
      name: client.serverName,
      status: client.status,
      toolCount: this.toolCache.get(client.serverName)?.length ?? 0,
      error: client.error,
      command: this.configs.get(client.serverName)?.command ?? "",
    }));
  }

  /** 已连接的客户端列表；适配器只遍历这些。 */
  clientsList(): McpClient[] {
    return [...this.clients.values()];
  }

  toolsOf(serverName: string): McpToolInfo[] {
    return this.toolCache.get(serverName) ?? [];
  }

  /**
   * 按需连接单台服务器并缓存工具元数据。
   *
   * 与 startAll 的区别：只拉起指定子进程，供懒连接路径使用。
   * 并发调用共享同一个 Promise，避免重复握手。
   *
   * @param serverName 服务器名。
   * @returns true 表示已连接。
   */
  async ensureServerConnected(serverName: string): Promise<boolean> {
    const client = this.clients.get(serverName);
    if (!client) return false;
    if (client.status === "connected") return true;
    let pending = this.connecting.get(serverName);
    if (!pending) {
      pending = (async () => {
        await client.connect();
        if (client.status === "connected") {
          this.toolCache.set(serverName, await client.listTools());
        }
      })();
      this.connecting.set(serverName, pending);
    }
    await pending;
    // 重新从 map 读取，避免 TS 对 client.status 的流分析误判
    // （connect 内部会改状态，但静态分析看不到）。
    return this.clients.get(serverName)?.status === "connected";
  }

  /**
   * 委托工具调用。
   *
   * @throws 服务器名未知时抛错（编程期配置错误，设计上允许上抛）。
   */
  async callTool(serverName: string, toolName: string, args: Record<string, unknown>): Promise<McpCallResult> {
    const client = this.clients.get(serverName);
    if (!client) throw new Error(`Unknown MCP server "${serverName}"`);
    return client.callTool(toolName, args);
  }

  /** 并行关闭全部客户端；尽力清理，不抛异常。 */
  async shutdown(): Promise<void> {
    await Promise.all([...this.clients.values()].map((client) => client.close()));
  }
}
