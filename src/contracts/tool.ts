/**
 * 工具契约。
 *
 * 工具只知道自己的名字、参数的 JSON Schema，以及如何完成一次副作用。它刻意不感知
 * 权限、截断和对话记录：这些是挂在循环钩子上的策略。正是这种分离，让同一个工具
 * 能在不同权限模式下运行。
 */
export interface ToolSchema {
  /** 工具名，模型调用时使用的唯一键。 */
  name: string;
  /** 给模型看的用法说明；措辞会直接影响工具选择。 */
  description: string;
  /** 参数的 JSON Schema。 */
  parameters: Record<string, unknown>;
}

export interface ToolResult {
  /** 回传给模型的文本，必须自解释、可据以行动。 */
  content: string;
  /** 仅供 UI 使用的结构化数据，永不发送给模型。 */
  details?: unknown;
  /** 只有工具确实无法完成工作时才为 true。非零退出码不算错误。 */
  isError?: boolean;
}

export interface ToolContext {
  /** 本次运行的工作区根；工具的所有路径都必须落在它内部。 */
  projectRoot: string;
  /** 取消信号；长耗时工具必须监听并尽快退出。 */
  signal: AbortSignal;
  /** 为长耗时工具提供增量进度（仅 UI 使用，不进入对话记录）。 */
  onUpdate?: (chunk: string) => void;
}

export interface AgentTool {
  /** 工具名，注册表与模型共享的键。 */
  name: string;
  /** 模型可见的说明，写清“什么时候该用它”。 */
  description: string;
  /** 参数 JSON Schema，模型据此生成调用参数。 */
  parameters: ToolSchema["parameters"];
  /** 只读工具在工作区内自动放行；写操作默认需要审批。 */
  readOnly?: boolean;
  /**
   * 执行一次工具调用。
   *
   * @param args 模型给出的参数；实现方负责校验与兜底。
   * @param ctx  工作区根、取消信号与进度回调。
   * @returns 回传文本、可选的结构化详情与失败标记。
   * @throws 工具层故障可抛 `ToolError`；循环会把它转成 `isError` 结果，绝不冒泡到进程。
   */
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

/**
 * 把工具收窄成面向模型的结构。
 *
 * @param tool 任意已注册工具。
 * @returns 去掉 `execute` 闭包后的 schema，可安全序列化进模型请求或 trace。
 */
export function toolSchema(tool: AgentTool): ToolSchema {
  return { name: tool.name, description: tool.description, parameters: tool.parameters };
}
