import type { Message } from "./messages.js";
import type { ToolSchema } from "./tool.js";

/**
 * 循环眼中的“当前对话”。
 *
 * `transformContext` 接收它并返回一个可能更小的版本；这是唯一允许重写历史的地方
 * （压缩）。循环本身永远不会原地修改调用方传入的数组。
 */
export interface AgentContext {
  /** 本轮生效的系统提示词。 */
  systemPrompt: string;
  /** 投影后的对话历史；调用方与循环都不能原地修改它。 */
  messages: Message[];
  /** 本轮可用的工具 schema，顺序即模型看到的顺序。 */
  tools: ToolSchema[];
}
