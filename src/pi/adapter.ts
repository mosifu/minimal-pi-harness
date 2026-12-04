import { Type } from "@earendil-works/pi-ai";
import type { AgentTool as PiAgentTool } from "@earendil-works/pi-agent-core";
import type { AgentTool, ToolContext } from "../contracts/tool.js";
import { createBuiltinTools } from "../tools/index.js";
import { ToolError } from "../contracts/errors.js";

/**
 * 自研工具 → Pi AgentTool 的薄适配器。
 *
 * 为什么保留自研 `AgentTool`：它已在 17 条工具测试里被验证，逻辑不该重写。
 * 为什么需要适配：Pi 要求 TypeBox schema、`execute(toolCallId, params, signal)`
 * 以及 `{content: TextContent[], details}` 返回形状。
 *
 * Flow:
 *   自研 tool.parameters(JSON Schema 对象) → Type.Unsafe(原样透传，避免二次翻译)
 *   自研 execute(args, ctx) → Pi execute(id, params, signal)
 *   ToolResult.content(string) → [{type:"text", text}]
 *
 * 副作用：无。权限、截断、记录都不在这里，仍由 runtime 的钩子负责。
 */
export function toPiTool(tool: AgentTool, projectRoot: string): PiAgentTool {
  return {
    name: tool.name,
    label: tool.name[0]!.toUpperCase() + tool.name.slice(1),
    description: tool.description,
    // 直接把 JSON Schema 当作 TypeBox schema 透传；pi-ai 校验普通 JSON Schema。
    parameters: Type.Unsafe(tool.parameters),
    execute: async (toolCallId, params, signal) => {
      const ctx: ToolContext = { projectRoot, signal: signal ?? new AbortController().signal };
      const result = await tool.execute(params as Record<string, unknown>, ctx);
      // Pi 契约：失败要 throw，而不是把错误写进 content。
      if (result.isError) throw new Error(result.content);
      return {
        content: [{ type: "text" as const, text: result.content }],
        details: result.details ?? {},
      };
    },
  };
}

/**
 * 额外注册的只读工具名。
 *
 * Pi AgentTool 没有 readOnly 字段，权限层只能靠这张表识别。
 * 由 createPiTools 在装配时填充，避免 isReadOnlyTool 只认七件内置工具
 * 而把 load_skill 等扩展工具误判为写操作（Plan Mode 下会被错误拒绝）。
 */
const extraReadOnlyTools = new Set<string>();

/**
 * 把工具适配成 Pi 工具数组。
 *
 * 副作用：把 extra 中标为 readOnly 的工具名登记进只读表。
 *
 * @param projectRoot 工作区根。
 * @param extra       额外工具（如 load_skill），默认空数组。
 * @returns 适配后的工具列表。
 */
export function createPiTools(projectRoot: string, extra: readonly AgentTool[] = []): PiAgentTool[] {
  extraReadOnlyTools.clear();
  for (const tool of extra) {
    if (tool.readOnly === true) extraReadOnlyTools.add(tool.name);
  }
  return [...createBuiltinTools(), ...extra].map((tool) => toPiTool(tool, projectRoot));
}

/** 供权限层识别“只读”语义；Pi AgentTool 没有 readOnly 字段。 */
export function isReadOnlyTool(name: string): boolean {
  if (extraReadOnlyTools.has(name)) return true;
  return createBuiltinTools().some((tool) => tool.name === name && tool.readOnly === true);
}

export { ToolError };
