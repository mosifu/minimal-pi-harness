import type { AgentTool } from "../contracts/tool.js";
import { createBuiltinTools } from "../tools/index.js";
import type { McpManager } from "./manager.js";
import type { McpToolInfo } from "./client.js";

/**
 * MCP 工具 → 本项目 AgentTool 适配器。
 *
 * Flow: 遍历已连接客户端 → 枚举缓存工具 → 处理命名冲突 → 注册为统一工具。
 * 命名：原名空闲则直接用；冲突则加 `<server>_` 前缀；仍冲突则跳过。
 *
 * Input: MCP 管理器与已占用工具名集合。
 * Output: 新增的 AgentTool 数组。
 * 副作用：无（不修改 manager 状态）。
 *
 * @param manager 已 startAll 的管理器。
 * @param existingNames 已被内置/扩展工具占用的名字。
 * @returns 适配后的工具数组。
 */
export function mcpToolsToAgentTools(
  manager: McpManager,
  existingNames?: ReadonlySet<string>,
): AgentTool[] {
  const tools: AgentTool[] = [];
  // 默认把七件内置工具视为已占用，避免覆盖它们。
  const occupied = new Set(existingNames ?? createBuiltinTools().map((t) => t.name));

  for (const client of manager.clientsList()) {
    if (client.status !== "connected") continue;
    for (const tool of manager.toolsOf(client.serverName)) {
      let name = tool.name;
      if (occupied.has(name)) name = `${client.serverName}_${name}`;
      if (occupied.has(name)) continue; // 病态双重冲突：跳过
      occupied.add(name);
      tools.push(mcpToolToAgentTool(name, client.serverName, tool, manager));
    }
  }
  return tools;
}

/** 把单个 MCP 工具元数据转成本项目 AgentTool。 */
function mcpToolToAgentTool(
  registeredName: string,
  serverName: string,
  tool: McpToolInfo,
  manager: McpManager,
): AgentTool {
  return {
    name: registeredName,
    description:
      `${tool.description || `MCP tool ${tool.name} from server "${serverName}"`} ` +
      `(MCP tool provided by server "${serverName}")`,
    parameters: normalizeSchema(tool.inputSchema),
    // MCP 工具的读写语义未知，保守地标记为非只读——走权限闸门。
    readOnly: false,
    execute: async (_args, ctx) => {
      const result = await manager.callTool(serverName, tool.name, _args);
      // MCP 的 isError 语义映射到本项目 ToolResult；ctx 未用但契约要求保留。
      void ctx;
      return {
        content: result.text,
        details: {
          mcpServer: serverName,
          mcpTool: tool.name,
          isError: result.isError,
        },
        isError: result.isError,
      };
    },
  };
}

/** MCP 工具携带 JSON Schema；保证是合法的 object 型模式。 */
function normalizeSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const base = schema && typeof schema === "object" ? { ...schema } : {};
  if (base.type !== "object") return { type: "object", properties: {}, additionalProperties: true };
  return base;
}
