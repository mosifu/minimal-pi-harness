# MCP stdio 接入

> 实现日期：2026-12-04
> 依赖：`@modelcontextprotocol/sdk` 1.32.2（本项目新增的第一个非 Pi/zod 运行时依赖）。

## 一、为什么值得新增依赖

MCP（Model Context Protocol）是 Agent 岗的核心考点，也是开放协议。
自己实现 JSON-RPC 握手、stdio 帧解析、工具枚举与调用，既不划算也容易出错。
官方 SDK 提供 `StdioClientTransport` 与 `Client`，本项目只做**故障隔离**与**工具适配**——
这是真正体现工程判断的部分。

## 二、四层结构

```text
config.json → mcpServers (zod 校验)
     ↓
McpManager        并行编排、工具缓存、状态快照
     ↓
McpClient × N     每条 stdio 连接、有界握手、故障降级
     ↓
StdioClientTransport → 子进程 (JSON-RPC over stdin/stdout)
     ↓
mcpToolsToAgentTools → 统一工具数组 → Pi AgentTool
```

| 文件 | 职责 |
|---|---|
| `src/mcp/schema.ts` | zod 配置契约，超时上限 120s |
| `src/mcp/client.ts` | 单连接生命周期：五态状态机 |
| `src/mcp/manager.ts` | 并行 startAll / shutdown、状态快照 |
| `src/mcp/adapter.ts` | MCP 工具 → 本项目 AgentTool、命名冲突消解 |

## 三、故障隔离：四道防线

| 故障场景 | 捕获位置 | 对外表现 |
|---|---|---|
| 进程无法启动 / initialize 超时 | `client.connect()` 的 catch | `status=error`，异常不外抛 |
| `listTools` 失败 | `client.listTools()` 的 catch | 转 error 态，返回空工具列表 |
| 工具执行抛异常 | `client.callTool()` 的 catch | 归一化为 `isError:true` 的文本 |
| 未知服务器名 | `manager.callTool()` 显式检查 | 抛错（编程期配置错误） |

关键机制：`Promise.race` 给握手加有界等待，定时器 `.unref()` 避免拖住事件循环。
因为 `client.connect()` 内部消化异常，`Promise.all` 在结构上不可能因单台服务器失败而整体 reject。

## 四、配置示例

```json
{
  "provider": "mock",
  "mcpServers": {
    "test-mcp": {
      "command": "node",
      "args": ["./fixtures/mock-mcp/server.mjs"],
      "timeoutMs": 10000
    }
  }
}
```

字段：`command`（必填）、`args`、`env`、`cwd`、`timeoutMs`（≤120000，默认 10000）。

## 五、验证

| 检查 | 结果 |
|---|---|
| `npm test` | **72 条通过**（新增 8 条 MCP 测试） |
| typecheck / lint / build | 全绿 |
| `--mcp` 实测 | `[mcp] 1/1 servers connected`，2 tools |
| 集成测试 | 真实 stdio 子进程握手、调用、isError 透传 |

`fixtures/mock-mcp/server.mjs` 暴露 `echo` 与 `fail` 两个工具，确定性、零网络。

## 六、可讲点（面试用）

> "MCP 接入的核心不是协议本身——SDK 已经封装好了。真正的工程判断是故障隔离：
> 我把每条连接的所有异常都降级为状态，让上层的 Promise.all 在结构上不可能因单点失败而整体崩溃。
> 一台 MCP 服务器挂掉，harness 带着剩余工具照常工作。工具注入走统一注册表，
> 命名冲突时加服务器名前缀——模型不需要知道工具来自内置还是外部。"

## 七、边界与代价（如实声明）

- **只支持 stdio**，不支持 HTTP/SSE。v1 的最小契约足够覆盖本地工具服务器。
- **MCP 工具一律标为非只读**，走权限闸门——因为外部工具的实际副作用未知，
  保守处理比信任元数据安全。
- **新增了运行时依赖**，README 中"依赖仅 Pi SDK 与 zod"的声明需要更新为"+ MCP SDK"。
- **`--mcp` 命令会启动并关闭所有服务器**，是只读快照，不执行工具调用。
