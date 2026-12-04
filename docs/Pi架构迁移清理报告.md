# Pi 架构迁移清理报告

> 日期：2026-12-04
> 范围：`minimal-pi-harness/` 仓库
> 提交：`63a4a11 refactor：清理 Pi 架构迁移后未使用的旧循环代码`

## 一、结论

项目已切换到 Pi SDK 架构后，代码中残留一套完整的旧自研循环及其配套契约。本次清理删除 8 个文件、净减 1700 行，并同步修正文档。清理后门禁全绿，功能无回退。

## 二、清理清单

| 文件 | 行数 | 引用情况 | 删除理由 |
|---|---:|---|---|
| `src/kernel/loop.ts` | 1025 | 仅 `tests/kernel.test.ts` | 旧自研循环，已被 Pi `Agent` 取代 |
| `tests/kernel.test.ts` | 358 | 只测旧循环 | 随被测代码一并删除 |
| `src/model/mock.ts` | 128 | 仅旧循环测试 | 旧 scriptedModel，已由 `fauxProvider` 取代 |
| `src/kernel/registry.ts` | 80 | 仅旧循环测试 | 旧工具注册表，Pi 用 `pi/adapter.ts` |
| `src/contracts/budget.ts` | 23 | 仅旧循环 | 旧预算契约 |
| `src/contracts/context.ts` | 17 | 仅旧循环 | 旧上下文契约 |
| `src/contracts/stream.ts` | 50 | 仅旧循环与旧 mock | 旧流契约 |
| `src/contracts/index.ts` | 10 | 无人引用 | 聚合导出，从未被使用 |
| **合计** | **1691** | | |

判定方法：逐个追踪 import 关系，而非按文件名猜测。关键确认点——新代码里的 `StreamFn` 来自 `@earendil-works/pi-agent-core`，不是旧的 `contracts/stream.ts`；`tools/{args,diff,glob,walk}.ts` 仍被七件工具使用，保留。

## 三、验证

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过 |
| `npm test` | **54 条通过**（原 70 条，差额为已删的 16 条旧循环测试） |
| `npm run build` | 通过 |
| 残留引用扫描 | 无 `kernel/`、`scriptedModel`、旧契约的引用 |
| 仓库同步 | `origin/master` 一致 |

文档同步：`README.md`、`TINY.md`、`docs/实施文档.md`、`docs/CONTRACT_NOTES.md` 的目录说明与测试数已更新。`CONTRACT_NOTES.md` 中指向旧实现的两条契约记录标注为"历史"，保留其说明价值但不冒充当前实现。

## 四、为什么使用 Pi 框架更好

这是本次迁移的核心判断，分五个维度说明。

### 4.1 责任边界更清晰

迁移前，TinyCode 自己实现轮次循环、流式解析、工具调度、终止判断、取消传播，约 1000 行核心代码。迁移后：

```text
Pi Agent：轮次循环、流式解析、工具调度、终止判断
TinyCode：streamFn / transformContext / beforeToolCall / afterToolCall / subscribe
```

**收益**：核心循环的正确性由 SDK 保证，团队只需维护五个策略槽位。删除的 1025 行不是功能损失，而是不再需要重复实现的职责。

### 4.2 流式协议边界更规范

旧循环自己处理 token 流，遭遇过"累积文本 vs 增量文本"的经典问题（见 `修复文档.md` FIX-001）。Pi 的 `message_update` 事件明确定义了累积语义，配合 `message_end` 终态，边界清晰可断言。

**收益**：减少自研协议带来的隐性 bug。本次修复的 FIX-001 / FIX-003 / FIX-004 都发生在**我们的事件映射层**，而非 SDK 内部——问题更容易定位，因为契约是明确的。

### 4.3 事实来源可验证

PI SDK 的类型定义（`.d.ts`）是权威契约。开发过程中通过读取真实类型确认了 `AgentTool.execute` 签名、`fauxProvider` 用法、`createProvider` + `openAICompletionsApi` 配方。若自研循环，这些契约需要自己定义、自己维护、自己证明正确。

**收益**：`docs/接入真实模型.md` 里的配置方式不是推测，而是从 SDK 源码核对而来。这对求职面试很关键——你能说清"这个字段为什么这样写"。

### 4.4 扩展能力现成可用

Pi 生态提供 provider 目录、模型目录、工具协议、会话类型。本项目接入阿里百炼时，用 `createProvider` + `openAICompletionsApi` 组合即可，无需自己实现 OpenAI-compatible 客户端。

**收益**：新增 provider 的成本从"写一套 HTTP 流解析"降为"配置一个 baseUrl + 认证解析"。

### 4.5 求职叙事更强

面试官关心的是"你能不能分清什么是框架能力、什么是你的工程判断"。使用 Pi 框架后，本项目可讲的点更集中：

- 为什么把循环交给 SDK，自己只做策略层
- 五个槽位各自解决什么问题
- 如何把 SDK 事件归一化成产品级事件，避免原始协议泄漏到 UI
- 如何用 `fauxProvider` 做零网络的确定性测试

**代价（如实声明）**：使用框架意味着对 Pi SDK 的版本和 API 有依赖；如果 SDK 升级破坏兼容，适配层需要跟进。这个代价可接受，因为适配层集中在 `src/pi/`，影响面可控。

## 五、公开仓库安全检查

仓库转为公开后执行了七项检查：

| 检查项 | 结果 |
|---|---|
| 真实密钥值（`sk-`/`ghp_`/`AKIA`/私钥头） | 无 |
| 密钥文件（`.pem`/`.key`/`.env`/`id_rsa`） | 无 |
| 连接串、真实邮箱、本机绝对路径 | 无 |
| `.idea`/`.vscode`/`.workbuddy`/日志/SQL | 无 |
| 提交作者邮箱 | noreply 格式，未暴露真实邮箱 |
| remote 内嵌 token | 无 |
| 入库图片 EXIF | 无图片 |

发现一处暴露：`docs/接入真实模型.md` 含百炼专属端点域名。本次已改为 `<你的百炼 OpenAI-compatible 端点>` 占位符；真实端点仅保留在本地被 gitignore 的 `.tinycode/config.json`。

## 六、可讲点总结

1. **清理不是删代码，是消除重复职责**：1025 行旧循环删除后，职责由 SDK 承担，项目边界更清晰。
2. **判定依据是引用关系，不是文件名**：逐个追踪 import，确认 `StreamFn` 等类型来自 SDK 而非旧契约。
3. **文档必须同步**：代码删除后，目录说明、测试数、契约记录都要更新；历史记录标注为历史，不冒充当前实现。
4. **公开仓库的隐私检查要主动**：密钥不入误判为"没问题"，专属端点这类信息同样需要处理。
