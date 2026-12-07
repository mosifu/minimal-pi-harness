import { VERSION } from "../version.js";

/**
 * 命令行帮助文本。
 *
 * 与参数解析同处源码，避免 README 与实现漂移。
 * 零基础使用者第一个命令通常是 --help，这里的每一条都必须在 index.ts 中实现。
 */
export const USAGE = `minimal-pi-harness ${VERSION}

一个终端编码智能体骨架。Pi SDK 持有 Agent 循环，本项目挂接策略层
（权限闸门、上下文投影、事件落盘、审计与评估）。

用法:
  node dist/cli/index.js [选项]             交互模式（连续对话）
  node dist/cli/index.js -p "任务" [选项]   一次性模式（跑完退出）

快速上手（无需密钥）:
  node dist/cli/index.js --mock            进入交互模式
  node dist/cli/index.js -p "说收到" --mock  跑一次任务

通用选项:
  -h, --help              显示本帮助
  -v, --version           显示版本
  -p, --print <文本>      一次性执行任务；省略则进入交互模式
  --mock                  使用脚本化模型，无需 API key
  --model <ref>           指定模型，如 dashscope/qwen-plus
  --base-url <url>        OpenAI-compatible 端点
  --permission-mode <m>   ask | auto | plan（默认 ask）
  --plan                  只读模式，等价于 --permission-mode plan
  --hooks                 打印 PreToolUse/PostToolUse/Stop 日志
  --tui                   全屏界面（需 TTY）；含滚动对话区与实时费用状态栏

会话选项:
  continue                恢复会话；多个候选时列出让你选（等同 --continue）
  --continue              同上
  --session <id>          恢复指定会话
  --list-sessions         列出所有会话

查看信息:
  --list-models           列出已检测到密钥的 provider
  --mcp                   显示 MCP 服务器状态

评估:
  --eval <file.jsonl>     运行数据集评估
  --eval-version <label>  报告版本标签（配合 --eval）
  --eval-out <file>       报告写入文件（配合 --eval）
  --compare <a> <b>       对比两份评估报告

交互模式斜杠命令（输入 /help 查看全部）:
  /help /new /clear /resume /sessions /model /skills /mcp
  /continue /compact /trace /metrics /cost /status /exit

配置优先级: CLI 参数 > 环境变量 > .minipi/config.json > 默认 mock
密钥只从环境变量读取，绝不写入 config.json。详见 docs/接入真实模型.md
`;
