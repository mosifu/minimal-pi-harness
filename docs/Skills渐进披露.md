# Skills 渐进披露

> 实现日期：2026-12-04
> 对应面试预演自检的第三步。

## 一、机制

渐进披露（progressive disclosure）的核心：**系统提示词只放元数据，正文按需加载**。

```text
启动 → 发现 skills/<name>/SKILL.md
     → 解析 frontmatter（name + description）
     → 索引进系统提示词（一行一个技能）
     → 模型判断相关时调用 load_skill(name)
     → 完整正文才进入上下文
```

100 个技能也只占 100 行元数据——正文平时根本不进上下文。

## 二、文件约定

技能放在项目根的 `skills/<name>/SKILL.md`（可随仓库提交）：

```markdown
---
name: code-review
description: Review code changes for correctness. Use when asked to review or audit code.
---

# Code Review

1. Read the changed files fully before commenting.
...
```

- `name`：技能名，缺省用目录名
- `description`：一句话用途，进入系统提示词索引
- frontmatter 之后的 Markdown 是正文，仅 `load_skill` 时加载

发现顺序：用户级 `~/.minipi/skills/` → 项目级 `<root>/skills/`，后者覆盖前者。
菜单按 name 排序，保证模型每次会话看到的顺序一致。

## 三、代码位置

| 文件 | 职责 |
|---|---|
| `src/skills/loader.ts` | frontmatter 解析、技能发现 |
| `src/skills/registry.ts` | 注册表、`summaryText()` 索引、`load_skill` 工具 |
| `src/cli/index.ts` | 装配：索引进系统提示词，工具注册到 Pi |

`load_skill` 是**一件普通工具**，没有特殊通路——权限、事件、日志自动适用。

## 四、验证

| 检查 | 结果 |
|---|---|
| `npm test` | **62 条通过**（新增 8 条技能测试） |
| typecheck / lint / build | 全绿 |
| CLI 实测 | `[skills] discovered 1` |
| 上下文节省 | 索引 112 字符 vs 正文 366 字符，**节省 77%** |

## 五、可讲点（面试用）

> "Skill 系统采用渐进披露：系统提示词只放 name + description，
> 模型判断相关时才用 load_skill 读正文。100 个技能也只占 100 行元数据。
> load_skill 本身就是注册表里的一件普通工具，不设特殊通路——
> 这样权限闸门、事件流、日志都自动覆盖它。实测单个技能节省 77% 的上下文。"

这段回答体现了三点：上下文工程的成本意识、注册表设计的统一性、量化验证。

## 六、边界与代价（如实声明）

- **frontmatter 只支持简单 `key: value`**，不引入 YAML 依赖——技能元数据不需要嵌套结构。
- **项目级同名技能覆盖用户级**，是刻意选择（项目优先），不是 fail-fast。
- **正文进入上下文后不会自动卸载**；这是工具结果，生命周期由会话管理，
  后续可做自动压缩摘要（尚未实现）。
- **节省 77% 是单技能样本**，技能越多、正文越长，节省比例越高。
