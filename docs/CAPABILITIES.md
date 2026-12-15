# 能力边界

| 能力 | 提供方 | 独立验收 |
| --- | --- | --- |
| 解析、词法绑定、shadow、Schema 推导、名义类型及 Option | dari-core | comments、named-plans、shadow-bindings、selector |
| SQL 关系处理、联接、集合、分组、排序、上界 | dari-core | composition、pipeline-relations、set |
| 有限计算、日历及共享语义类型 | dari-core | calendar、context-block、unwrap-or、ports |
| 远端结果类型和领域算子约束 | ModelCheckPort | 独立夹具及 ports；生产能力由具体集成验收 |
| 已证明模型计划的参数绑定 | ModelExecutionPort | ports 验证不重新检查或规划 |
| tree、UseValue、Table、报告结构及数据回执 | dari-core | ports、selector、context-block |
| 生产图表、额外有限函数、报告样式 | HostPort | 集成方验收 |
| CLI、JSONL 服务、集成加载和独立运行包 | dari | 打包及服务验收 |
| 诊断、补全、悬停、跳转、文档符号 | dari 的 LSP | lsp |
| 业务模型源码、Wasm、知识检索、附件和消息投递 | 集成方 | 不进入语言核心 |
| 统计和台账的逐步证明、关联和评分的计划回执 | dari-model | capability-model-test.ts |

## 规则、证明与会话

[组合推理引擎](../packages/dari-model/src/composition-engine.ts)从 targets 倒推 inputs。solveComposition 对同口径候选按整个依赖图选优，出现不同口径时返回 Ambiguous，超出预算时返回 Blocked。verifyComposition 重新求解并核对结果。适配器必须先绑定主体、时钟、单位、版本和粒度，之后仍需经过各自的执行检查。参见[工厂示例](../examples/composition.mjs)及[独立穷举对照](../tests/composition-oracle-test.ts)。

[通用规则](../packages/dari-model/src/capability-model.ts)以能力事实和应用路径为输入。采样归约按输入粒度和值类型匹配，台账按去重主体、分子、分母等角色连接。proveCapability 产生 v1 证明，verifyCapability 从独立输入重放。见[车间与订单样例](../tests/capability-model-test.ts)。

[计划回执](../packages/dari-model/src/capability-receipt.ts)核对投影和多输入边界。编译证明、会话许可、交付时的明细对账分别生效。客户端只传 plan_ref，不能提交自制证明。语言语法和编辑器协议保持兼容。

每个远端顶层节点至多 500 行；普通表格和折线图最多 500 行，透视表和其余图表最多 110 行。具体模型可拒绝尚未支持的远端算子组合。单元测试不需要业务仓库、运行服务或生产数据。
