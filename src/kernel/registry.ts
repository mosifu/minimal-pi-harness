import type { AgentTool, ToolSchema } from "../contracts/tool.js";
import { toolSchema } from "../contracts/tool.js";

/**
 * 模型看到的唯一一份扁平工具菜单。
 *
 * 两条规则，都是承重墙：
 *   1. 重名立即失败。静默覆盖会让工具行为取决于注册顺序，出问题几乎无法排查。
 *   2. 插入顺序稳定。模型每次会话看到同一份菜单，工具选择才可复现，
 *      而不是微妙地依赖注册顺序。
 *
 * 内置工具先注册；`load_skill`、子代理工具和 MCP 工具加入同一命名空间。
 * Map 本身保持插入顺序，正好满足需求，不需要再维护第二个数组。
 */
export class ToolRegistry {
  /** 名字 → 工具；Map 天然保持插入顺序。 */
  private readonly byName = new Map<string, AgentTool>();

  /**
   * 按工具自身的名字注册一个工具。
   *
   * @param tool 已构造完成的工具；`name` 就是模型调用时使用的键。
   * @throws 名称已存在时抛错。这里故意不覆盖：静默遮蔽会让工具选择依赖启动顺序。
   */
  register(tool: AgentTool): void {
    if (this.byName.has(tool.name)) {
      throw new Error(`Duplicate tool name: "${tool.name}" (refusing to shadow an existing tool)`);
    }
    this.byName.set(tool.name, tool);
  }

  /**
   * 按顺序批量注册。
   *
   * @param tools 待注册工具；遇到第一个重名就停止，先注册的保持不变
   *              （调用方都在启动阶段装配，半成品注册表会被整体丢弃）。
   */
  registerAll(tools: readonly AgentTool[]): void {
    for (const tool of tools) this.register(tool);
  }

  get(name: string): AgentTool | undefined {
    return this.byName.get(name);
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  /**
   * @returns 按注册顺序排列的工具。这个顺序就是模型看到的顺序，
   *          并且按设计跨会话保持稳定。
   */
  list(): AgentTool[] {
    return [...this.byName.values()];
  }

  /**
   * 把注册表投影成面向模型的菜单。
   *
   * @returns 每个工具一条 `{name, description, parameters}`，顺序与 `list()` 一致。
   *          刻意丢掉 `execute` 闭包，使请求可以被序列化而不泄漏函数。
   */
  schemas(): ToolSchema[] {
    return this.list().map(toolSchema);
  }

  get size(): number {
    return this.byName.size;
  }
}

/**
 * 外部工具（MCP）可能与内置工具重名。加上服务名前缀既能保持命名空间扁平，
 * 又能让来源在对话记录里一眼可辨。
 */
export function withServerPrefix(server: string, tool: AgentTool): AgentTool {
  const safeServer = server.replace(/[^a-zA-Z0-9_]/g, "_");
  return { ...tool, name: `${safeServer}_${tool.name}` };
}
