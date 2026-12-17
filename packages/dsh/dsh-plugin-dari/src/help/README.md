# 手册维护

Guide 由 `workflow.md`、`dari.md`、自动目录和 `rules.md` 组成。总册解释计算模型，保留一份完整示例。目录使用注册表中的名称和 FAQ 标题。

Reference 按 `syntax::`、`ops::`、`figures::` 提供单点用法。每条独立说明签名、输入、结果、关键约束和最小用法。算子按 `help-entries.ts` 中的分组注册，组件见 `figure-entries.ts`。

FAQ 放在 `faq/`，用中文问题作标题，在 `help-files.ts` 注册 `faq::` 名称。先回答问题，再给组合示例和成立条件，具体契约引用参考条目。

每个 Markdown 条目最多 100 行，首行一级标题，内部章节从二级开始。`dari_kg_info` 将条目标题渲染为二级，内部标题顺延一级。
