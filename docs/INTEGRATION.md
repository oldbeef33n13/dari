# 集成接口

`dari-core` 定义类型与证明规则；`dari` 组合 CLI、服务和编辑器。集成模块导出 `createIntegration(options)`，可以异步加载模型契约，然后返回检查与执行时使用的端口。

```ts
import type {Integration} from '@local/dari';
export async function createIntegration(options): Promise<Integration> {
    return {
        checker,  // ModelCheckPort
        executor, // ModelExecutionPort
        options: {host, contextType, contextContractId},
        symbols,  // 可选的模型符号源码位置
        inspect,  // 可选的应用知识查询，不属于语言类型规则
        close
    };
}
```

## 模型的两阶段链接

`ModelCheckPort` 发布 contractId、implementationId、types、datasets、relations 以及 `check_type(intent, encoded)`。输入包含类型化意图、稳定步骤身份及一次编码得到的 JSON/摘要/参数类型槽。返回 CheckedIntent：结果元素类型、容器、行数上界、opaque plan 与完整消费凭据。检查器不需要实现 `execute`，不接收运行期输入值，不读取业务行。

`ModelExecutionPort` 发布相同身份与 `execute(plan, parameters)`，对已经证明的计划绑定值并在后端执行，返回 `RemoteResult`：rows、columns 和 max_rows。行使用已发布列类型的 wire 编码，核心统一校验并解码；适配器负责驱动值到该编码的转换。远端 SQL 及其参数化过程留在适配器内部。执行器不需要实现 `check_type`。调用 `resolve(program, inputs, {model:executor, context, contextContractId})` 时显式提供执行端口；身份变化、输出列变化、超出上界均拒绝执行，不重新规划。

端口当前为同步接口；集成模块可异步初始化，网络/进程模型可由适配器使用持久工作进程桥接。语言文件不决定模型的位置、协议或技术栈。`ModelPort` 是两个接口的交集，集成方可以用同一个对象同时实现，但引擎分阶段消费。

生成代码、Wasm、RPC、业务知识地址及生产模型源码均属于集成方。模型的 wire 协议到 Type、ValueCodec 和 RemoteResult 的转换也由集成方实现。公共证明契约见 [模型 ABI](MODEL-ABI.md)。

## 数据库

CLI 和 service 将 `--database` 作为 options.database 交给集成模块。集成模块按需打开业务库，检查与 LSP 仅需模型。

远端结果按节点复用。检查证明每个远端阶段最多 500 行、普通表格和折线图最多 500 行，透视表和其余图表最多 110 行，执行时再次核对实际行数。

## 展现与上下文

`HostPort` 注册扩展组件、类型化有限函数、格式化和渲染。核心内置表格与 tree 结构，生产图表实现及 HTML/附件投递由宿主提供。源码中不认识宿主框架。

contextType/contextContractId 由集成方在检查时提供，执行请求提供相同身份和实际 context。没有内置的客户端会话、业务时区或预设字段。

## JSONL 服务

请求包含 `id`、`method` 及参数；响应包含同一 id 和 result，或可读的 error 文本。

- check：source，返回公开绑定类型与 warning
- resolve：source、inputs、context、contextContractId，返回 answer、artifacts、queries、dataDocument、deliveryId
- inspect：input，只有集成方实现此能力时可用

服务按源码、模型契约、模型实现、展现与 context 身份缓存已检查计划。运行时仍校验实际端口身份。`Program` 是包含 codec/端口对象的进程内计划，不承诺可 JSON 序列化。

## 组件悬停契约

LSP 对 `tree!` 的组件名和属性名提供悬停说明，包含用途、类型和必填性；数据引用属性同时显示检查器得到的具体类型。内置组件说明与必填属性校验共享 core 的组件契约。宿主扩展组件可通过 `HostPort.componentContracts` 提供说明；未提供时展示通用的图表 data、nodes、spec 契约，详细配置仍由 `checkFigure` 校验。

内置类型、宿主发布类型、模型类型及其枚举成员统一参与 hover 与补全。Context 是 context! 的选择器命名空间，展示各选择项的返回类型；它不是可构造的值类型。

## PostgreSQL 远端执行

使用支持 PostgreSQL 方言的本体模型。可信集成可传入 `{model, postgresEnv: "DARI_POSTGRES_URL"}`，连接串从指定环境变量读取。DSH 部署 profile 在插件配置的 `dari.postgresEnv` 中指定同一个环境变量。CLI 和 LSP 可通过 `--options` 传入该配置。SQLite 远端使用 `database`，两种连接配置互斥。

## 远端方言与 UQL 执行接口

远端方言由 `resolveDialect({dialect, postgres})` 解析：未声明时配置了 PostgreSQL 连接为 `Postgres`，否则为 `Sqlite`；显式声明取 `sqlite`、`postgres` 或 `uql`（大小写不敏感），且必须与连接配置一致。插件配置 `dari.dialect` 与可信集成的 `dialect` 选项使用同一取值，检查与执行使用同一方言，不一致时以 `Execution dialect differs from checked model` 拒绝。

UQL 方言只定义并导出执行契约，引擎实现由集成方提供：

```ts
import type {UqlExecutor} from '@local/dari-model';

const executor: UqlExecutor = {
  // 在同一只读快照内执行分页查询；给出 count 时同时执行精确计数
  read(page, count) { return {rows: engine.query(page.sql, page.bindings), total: count && engine.count(count.sql, count.bindings)}; },
  async close() { engine.disconnect(); },
};
```

- `read` 在宿主执行线程上同步返回；异步引擎像 PostgreSQL 执行器那样在 worker 中等待
- 引擎须支持模型渲染出的 UQL 函数、窗口函数和纯位置 `?` 绑定，并按模型发布的存储编码返回值；行数不得超过已证明的上界，宿主会复核
- 可信集成通过 `createIntegration({model, dialect: "Uql", uql: executor})` 传入执行器；DSH 部署 profile 在插件配置 `dari.uqlExecutor` 指定一个模块路径，该模块导出 `openUqlExecutor(options)` 并返回满足契约的对象，`loadUqlExecutor` 复核模块契约。UQL 方言缺少执行器时以 `UQL dialect requires a UQL executor` 拒绝
- UQL 远端不需要工作区 `dataFile`
- UQL 的 `pivot` 在远端按全局列序号做条件聚合，宿主将各列键值对还原为透视表。`fixed_bucket` 的时间原点与采用毫秒编码的比较参数在绑定时转换为纪元毫秒。

可用 IC 模型与 IC 数据运行 `node tests/uql-integration.ts /path/to/ic.wasm /path/to/ic.sqlite`：同一模型分别以 SQLite 与 UQL 方言执行 `tests/fixtures/uql` 的稿件，UQL 由测试内的 SQLite 参考执行器产出，两种方言的 `dataDocument` 必须一致，fail-closed 稿件按期望表拒绝。参考执行器只用于对照，不是引擎实现。

`truncate` 的取数和精确计数共享一个只读 PostgreSQL 快照。可将 `DARI_TEST_POSTGRES` 指向独立的空 PostgreSQL 数据库，运行 `node tests/postgres-integration.ts /path/to/ic.wasm`，用小型夹具和 SQLite 对照执行。

DSH 为每个模型实例顺序处理校验和计划生成。提交按工作区与会话顺序执行，取数和后处理由空闲的执行线程接手。SQLite 来源连接以只读方式打开。插件配置 `dari.maxConcurrentExecutions` 控制同时执行的提交数，取值为 1 至 100。SQLite 默认使用最多 4 个执行线程，并受可用 CPU 数限制。PostgreSQL 默认使用 8 个执行线程，每个活跃提交最多占用一个数据库连接。配置上限时应计入数据源的连接配额和本机资源。

### 远端转换步骤

集合能力在抽象成员的 `traits` 中以 `[Trait符号, 集合名]` 发布。`cast_as` 的 `body.traits` 和 `body.optional_traits` 分别携带必选和可选能力，投影表达式 `collection_count` 通过 `member` 标识待计数的集合。模型再次检查能力授权和关联基数。

Dari 将 `from_union!` 和 `union_all!` 的模型类型对齐编入远端意图。步骤的 `kind` 为 `cast_as`，`body.target` 为已发布的目标类型符号。模型检查源行是否保有身份、是否授权转换以及字段映射是否有效，返回转换后的结果 Schema、执行计划和覆盖转换步骤的证明回执。转换后的查询分支可参与远端 `union_all`，由模型校验各分支的输出 Schema。

实际使用需要模型实现该步骤。IC 模型的首批转换支持在设备源上筛选后转换到 `ic::AbstractDevice`。结果包含公共列、设备身份和域判别列。

### 知识发现和引用契约

`dari_kg_discover` 同时匹配实体名、数据集名和来源名，成员匹配包含模型发布的业务别名与说明。集合别名和实体名相同的情况下保留两类候选。使用完整的抽象类型或集合符号时，候选范围限定为该集合的成员。模糊检索只返回命中项，精确类型与运算能力以 `dari_kg_info` 发布的契约为准。

模型可在 `ontology.polymorphic_references` 发布引用数组。每个引用声明内部数据集 ID `datasetId`、公开符号 `dataset`、成员 `member`、判别字段 `discriminator`、解析后身份字段 `resolved`、说明 `description` 和候选数组 `targets`。每个候选声明 `relation`、`dataset`、`identity` 与 `kind`。引用候选范围由模型独立声明。路径搜索仅沿已发布的关系遍历，按遍历方向显示基数。指标覆盖范围与引用范围分别核对。

### UnionSet

模型可在构建信息 `ontology.abstract_dataset_unions` 中发布知识 ID `id`、发现词汇 `names` 和成员数据集的内部 ID `datasets`。可以同时发布公共行类型 `rowType` 和逐成员属性映射 `members`，其中每个映射包含 `dataset` 与 `fields`（公共属性和发布成员符号的二元组）。公共属性的结果类型来自模型的 `cast_as` 契约。集合要用于远端合并，模型须发布公共行类型及其成员映射。

`dari_kg_discover` 返回集合的成员范围。`dari_kg_info` 接受集合的知识 ID，并展示已声明的公共属性分别覆盖哪些成员。

使用 `from_union!(ic::AbstractDevice, ic::AbstractDevice::ALL)` 选择全部成员，或用 `from_union!(ic::AbstractDevice, [ic::NetworkDevice::SOURCE, ic::ServerDevice::SOURCE])` 选择子集。筛选可引用每个选中成员均具备筛选映射的公共属性。投影选择公共属性，排序和限行作用于合并结果。

```dari
data matches = query_remote! {
  let d = from_union!(ic::AbstractDevice, ic::AbstractDevice::ALL);
  let matched = d |> filter((d.sn == "SN-001") |> unwrap_or(False));
  let output = matched |> project({name: d.name, ip: d.ip, kind: d.resource_kind});
  output |> order_by(asc(output.name)) |> truncate(20)
};
```

投影列在所选成员均保证非空时为 `T`。所选成员中有可空来源或缺少映射时，结果为 `Option(T)`，缺映射的分支产生空值。所有选中成员均缺少映射时报错。具体执行仍以各成员的远端查询为基础。
