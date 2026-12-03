import type { AgentTool } from "../contracts/tool.js";
import { readTool } from "./read.js";
import { writeTool } from "./write.js";
import { editTool } from "./edit.js";
import { bashTool } from "./bash.js";
import { grepTool } from "./grep.js";
import { findTool } from "./find.js";
import { lsTool } from "./ls.js";

/**
 * 七件内置工具。
 *
 * “七”是刻意设的上限：菜单越小，模型选对工具的概率越高。其余能力通过 bash
 * 或扩展面（skills、MCP）提供，而不是继续往这个列表里加。
 *
 * `load_skill` 与子代理工具由各自模块注册，内置工具因此保持零依赖、可单独测试。
 *
 * @returns 顺序稳定的七个工具。项目相关状态在执行时从 `ToolContext` 读取，
 *          所以同一套工具可以服务同一进程内的多个工作区。
 */
export function createBuiltinTools(): AgentTool[] {
  return [readTool, writeTool, editTool, bashTool, grepTool, findTool, lsTool];
}

export { readTool, writeTool, editTool, bashTool, grepTool, findTool, lsTool };
