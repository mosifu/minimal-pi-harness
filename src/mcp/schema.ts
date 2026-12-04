import { z } from "zod";

/**
 * MCP stdio 服务器配置。
 *
 * 只支持 stdio 传输：子进程通过 stdin/stdout 承载 JSON-RPC。
 * v1 刻意不支持 HTTP/SSE——最小契约足够覆盖本地工具服务器场景。
 */
export const mcpServerSchema = z.object({
  /** 可执行文件路径或命令名。 */
  command: z.string().min(1),
  /** 命令行参数。 */
  args: z.array(z.string()).default([]),
  /** 叠加在 process.env 之上的每服务器环境变量。 */
  env: z.record(z.string()).default({}),
  /** 子进程工作目录。 */
  cwd: z.string().optional(),
  /** initialize 握手的有界等待；上限 120s 防止配置错误导致无限挂起。 */
  timeoutMs: z.number().int().positive().max(120_000).default(10_000),
});

/** 解析后的完整配置（默认值已填充），供 client 内部使用。 */
export type McpServerConfig = z.infer<typeof mcpServerSchema>;

/** 用户提供的配置（默认值可省略），供管理器构造与外部传入。 */
export type McpServerInput = z.input<typeof mcpServerSchema>;

/** 配置中的 mcpServers：以服务器名为键的 record。 */
export const mcpServersSchema = z.record(mcpServerSchema);

/**
 * 解析并校验 MCP 服务器配置。
 *
 * Flow: 原始配置对象 → zod 校验补默认值 → 以服务器名为键的 record。
 * 配置错误直接抛出（属编程期错误，不是运行期故障）。
 *
 * @param raw 配置中的 mcpServers 字段；undefined 返回空 record。
 * @returns 校验后的服务器配置表。
 */
export function parseMcpServers(raw: unknown): Record<string, McpServerConfig> {
  if (raw === undefined || raw === null) return {};
  return mcpServersSchema.parse(raw);
}
