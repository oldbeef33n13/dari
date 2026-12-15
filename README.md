# DARI

围绕数据获取、处理和展现的声明式流水线语言。类型系统证明各处理环节可以对接，模型通过独立接口证明远端查询；执行期绑定实际参数并核对结果契约。

同一 npm workspace 包含两个独立包：

| 包 | 职责 |
| --- | --- |
| `@local/dari-core` | 解析、名称绑定、类型检查、SQL DAG、执行、共享语义及模型/数据库/展现端口 |
| `@local/dari` | CLI、JSONL 服务、LSP、可信集成模块加载及 SQLite 适配器 |

核心不依赖 DSH、Telora、业务模型或具体数据库驱动。远端执行由集成适配器负责，结果按节点缓存并供展现使用。

## 开发与使用

需要 Node.js 24 及以上版本。

```sh
npm ci
npm run build
npm test
node packages/dari/lib/dari.mjs check examples/local.dari
node packages/dari/lib/dari.mjs run examples/local.dari
```

`check` 不读取业务行。`--database` 将业务数据库路径交给可信 integration，由适配器只读打开，图表或报告产物通过 `--output directory` 输出。两者均可配置 `--integration module.mjs --options '{...}'`。模型取数示例见 `examples/device.dari`，可使用独立夹具 `examples/demo-integration.mjs`，它查询 `devices(id,name,cpu,tenant)` 表；这些示例不依赖生产模型。

```sh
node packages/dari/lib/dari.mjs check examples/device.dari --integration examples/demo-integration.mjs
```

DARI 文件不能加载模块或执行任意 JavaScript；integration 是由启动命令选择的可信宿主代码。包之间通过各自公开出口引用，集成方按 [集成接口](docs/INTEGRATION.md) 提供模型与展现实现。

## 批量导出 SQL

```sh
dari generate-sql -o ./dari-sqls -f sqlite,uql ./cases/*.dari
dari generate-sql --model ./model.wasm --o ./dari-sqls -f postgres,uql \
  --now 2026-12-15T08:00:00+08:00 --timezone Asia/Shanghai @cases.txt
```

`@cases.txt` 每行一个文件名，相对路径以清单所在目录为准。默认从每份稿件所在目录向上查找 `dari.json` 的 `model`。所有稿件和方言共用启动时刻和本机时区，可用 `--now` 和 `--timezone` 固定。`--inputs` 接受 JSON 对象。

命令离线编译每份稿件的远端查询，写入 `<输出目录>/<方言>/<稿名>.sql`。同名稿件按输入顺序追加编号。`manifest.json` 记录本批文件、方言、生成路径、查询行号和失败诊断。单项失败时继续处理其余稿件，最终退出码为 1。重用输出目录时按本次清单选择文件。

```sql
--- data result
SELECT * FROM example WHERE owner = $1 AND active = $2
--- bindings: {"1":{"type":"String","ref":"prev_data"},"2":{"type":"Int","value":1}}
```

每段独立绑定，从 1 编号。PostgreSQL 的 `$n` 对应编号 `n`，SQLite 和 UQL 的 `?` 按出现顺序编号。`type` 使用模型参数的存储类型。模型自行生成的常量按绑定值推断类型，无法推断时标为 `Unknown`。

`value` 记录已编码的已知值，包括 `null`。未知值用 `ref` 标明上游查询或外部输入名，有多个依赖时使用名称数组。清单中 `deferred` 列出相应参数编号。执行前须按原稿表达式计算这些值。`truncate` 的总数查询单列为 `result.total`，透视排名随主查询一起生成。

## 编辑器

```sh
node packages/dari/lib/dari.mjs lsp --workspace /path/to/workspace
node packages/dari/lib/dari.mjs lsp --integration /path/to/integration.mjs --options '{...}'
```

LSP 使用标准 stdio 协议，提供多错误诊断、修复建议、补全、悬停、局部定义跳转和文档符号，支持增量文本变更与 UTF-16 位置。解析和类型来自同一编译前端。未配置模型时，远端证明明确显示为待完成，独立的本地节点仍继续检查；已发布的模型源位置可由 integration.symbols 提供。

Helix 配置与能力边界见 [编辑器集成](docs/EDITORS.md)。tree-sitter 位于 `editors/tree-sitter-dari` 子模块，初始化使用 `git submodule update --init`。

## 打包与部署

```sh
npm run build
node scripts/package-runtime.mjs /path/to/new-runtime-directory
```

运行包包含两个包的编译结果和启动入口，无需访问当前源码工作区或安装生产依赖。运行服务：

```sh
node /path/to/runtime/node_modules/@local/dari/dist/service.js \
  --integration /path/to/integration.mjs --options '{...}' \
  --database /path/to/database.sqlite
```

服务接收 JSONL 的 `check`、`resolve` 请求，可选 `inspect` 交给集成方处理。编辑器和检查服务不会调用模型执行期端口。源码兼容能力与职责见 [能力边界](docs/CAPABILITIES.md)，完整语法见 [语言设计](docs/LANGUAGE.md)。
