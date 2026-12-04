import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { McpServerConfig } from "./schema.js";

/**
 * 单条 stdio MCP 连接的生命周期。
 *
 * 设计原则：所有故障都降级为状态（status / error），
 * 一台服务器坏掉绝不让 harness 崩溃。
 */
export type McpConnectionState = "idle" | "connecting" | "connected" | "error" | "closed";

/** MCP 工具元数据；inputSchema 保持原始 JSON Schema。 */
export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** 工具调用结果：文本与 isError 分离，供权限/事件层消费。 */
export interface McpCallResult {
  text: string;
  isError: boolean;
}

/**
 * McpClient：封装一个 MCP server 子进程。
 *
 * Flow: connect() 有界握手 → listTools() 枚举工具 → callTool() 委托调用 → close() 清理。
 * 故障路径：超时 / 启动失败 / listTools 异常 → status=error，异常不外抛。
 */
export class McpClient {
  private client?: Client;
  private transport?: StdioClientTransport;
  private _status: McpConnectionState = "idle";
  private _error?: string;

  constructor(
    readonly serverName: string,
    private readonly config: McpServerConfig,
  ) {}

  get status(): McpConnectionState {
    return this._status;
  }

  get error(): string | undefined {
    return this._error;
  }

  /**
   * 建立连接并完成 initialize 握手，带超时保护。
   *
   * Flow: 构造 transport → Promise.race(握手, 定时器) → 成功置 connected / 失败置 error 并清理。
   * 副作用：拉起子进程；失败时尽力关闭半开连接。
   * 失败方式：不抛异常——所有错误记录到 status 与 error。
   */
  async connect(): Promise<void> {
    if (this._status === "connected") return;
    this._status = "connecting";
    this._error = undefined;
    const timeoutMs = this.config.timeoutMs ?? 10_000;

    this.transport = new StdioClientTransport({
      command: this.config.command,
      args: [...this.config.args],
      env: { ...process.env, ...this.config.env } as Record<string, string>,
      cwd: this.config.cwd,
      stderr: "pipe", // 协议走 stdout，stderr 单独隔离
    });
    this.client = new Client({ name: "minipi", version: "1.0.0" });

    try {
      await Promise.race([
        this.client.connect(this.transport),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`initialize timed out after ${timeoutMs}ms`)), timeoutMs).unref(),
        ),
      ]);
      this._status = "connected";
    } catch (error) {
      this._error = (error as Error).message;
      this._status = "error";
      await this.dispose();
    }
  }

  /**
   * 枚举远程工具。
   *
   * @returns 工具元数据；失败时置 error 态并返回空数组。
   * @throws 未连接时抛错（编程期错误，不属运行期故障）。
   */
  async listTools(): Promise<McpToolInfo[]> {
    this.assertConnected();
    try {
      const response = await this.client!.listTools();
      return (response.tools ?? []).map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: (tool.inputSchema ?? { type: "object" }) as Record<string, unknown>,
      }));
    } catch (error) {
      this.fail(`listTools failed: ${(error as Error).message}`);
      return [];
    }
  }

  /**
   * 调用远程工具，把内容块扁平化为模型可读文本。
   *
   * Input: 工具名与参数对象。
   * Output: { text, isError }；非文本块只计数并占位，空结果归一化为 "(empty result)"。
   * Flow: callTool → 拼接 text 块 → 统计其他类型 → 返回结果。
   * 失败方式：调用异常折叠为 isError:true 的文本，不抛给上层循环。
   *
   * @throws 未连接时抛错。
   */
  async callTool(toolName: string, args: Record<string, unknown>): Promise<McpCallResult> {
    this.assertConnected();
    try {
      const response = await this.client!.callTool({ name: toolName, arguments: args });
      const parts = Array.isArray(response.content) ? response.content : [];
      const textParts: string[] = [];
      let otherTypes = 0;
      for (const part of parts) {
        if (part.type === "text") textParts.push(part.text);
        else otherTypes++;
      }
      if (otherTypes > 0) textParts.push(`[${otherTypes} non-text content block(s) omitted]`);
      return {
        text: textParts.join("\n") || "(empty result)",
        isError: response.isError === true,
      };
    } catch (error) {
      return { text: `MCP tool call failed: ${(error as Error).message}`, isError: true };
    }
  }

  /** 关闭连接；幂等。 */
  async close(): Promise<void> {
    if (this._status === "closed") return;
    await this.dispose();
    this._status = "closed";
  }

  private fail(message: string): void {
    this._error = message;
    this._status = "error";
  }

  private assertConnected(): void {
    if (this._status !== "connected") {
      throw new Error(
        `MCP server "${this.serverName}" is not connected (${this._status}${this._error ? `: ${this._error}` : ""})`,
      );
    }
  }

  private async dispose(): Promise<void> {
    try {
      await this.client?.close();
    } catch {
      // best-effort teardown：半开连接清理失败不影响主流程
    }
    this.client = undefined;
    this.transport = undefined;
  }
}
