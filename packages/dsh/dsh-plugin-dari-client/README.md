# dsh-plugin-dari-client

Web 客户端的通用能力包：让 host 插件把一段 Markdown 作为消息推入会话，既进入模型上下文，也作为卡片出现在对话流里。与具体业务插件无关。

## 契约

host 插件推送一条 user 消息，`source.kind` 使用保留值：

```js
agent.inject({
  id: messageId,
  role: 'user',
  source: { kind: 'push-to-user', label: 'dari', href: 'file:///path/to/answer.md' },
  content: [{ type: 'text', text: 'Answer delivered' }],
});
```

| 字段 | 说明 |
| --- | --- |
| `source.kind` | 必须是 `push-to-user`，客户端据此认领该消息 |
| `source.label` | 可选，显示在卡片左上角的来源名；缺省时回退到 `source.kind` |
| `source.href` | 可选，Markdown 附件的 file URL 或同源 HTTP(S) URL；file URL 由 pathToFileURL 生成，经 DSH 鉴权的 api/file 通道读取，重载会话时重新读取 |
| `content` | 合法 DSH 文本块；无 `href` 时按 Markdown 展示，有 `href` 时作为简短交付通知进入模型上下文 |
| `source.interaction` | DARI 可选的图表交互附件，含 `version: 1`、与消息 ID 一致的 `deliveryId` 和同源附件 `href` |

附件兼容单独的 `table` 和 `chart`，多图多表使用 `charts` 和 `tables` 数组，每类最多 16 项。按正文位置分别挂载和回退。图块要求编号和原图链接唯一匹配。普通折线携带展示行和可选动作，`kind: 'figure'` 携带本地绘图用的 `figure`，不接受远程动作。

有 `actionId` 的表向宿主请求分页。`search: true` 时可在 `page` 请求中带上 `search` 关键词，搜索当前筛选范围内的全部行。`snapshot: true` 的表仅在已返回的可见行内分页和搜索，`total` 为可浏览行数，`matchedTotal` 在结果截断时标明匹配总数。

分类图通过 `link` 声明目标表和类别标签，明细表通过 `links` 声明关联图。客户端在同一条回答中校验双向引用与标签。选中类别后由表的分页动作携带 `filter: {chartId, index}`，其中 `index` 是原始类别行号。服务端根据已注册的动作解析筛选值。分类与关键词可同时使用。

打包方可在客户端脚本作用域提供 `__DARI_LINE_UI__.mount(element, payload, onStatus, drill?, host?)`，返回带 `destroy()` 的实例。仅在 `label` 为 `dari` 且交付 ID、附件版本和原图或表格段唯一匹配时挂载。组件报告 `ready` 后显示交互卡，保留「查看原图」或「查看原表」。交互附件或组件加载失败、超时或缺少适配器时继续显示原文。

客户端注入 `sessions` 和 `conversation`。适配器的 `host.followUp(prompt)` 使用消息所属会话的 `requestDraftInitialization` 追加草稿，不自动提交。`host.view(actionId, parameters, signal)` 复用下钻路由，按动作提交自然日范围、零基页码或设备档案请求。档案查询只传动作标识和会话归属信息。

当会话提供 `sessionId` 时，单个动作使用 `chart.drill`，多个动作使用 `chart.drills`。每项包含 `actionId`、`rows`、`metric` 和 `target`。目标 `device` 表示按设备查看，`site` 表示按站点查看。单设备动作可省略 `target`。多个目标可用时先显示选择按钮，选定后调用 `drill(rowIndex, signal, actionId)`。请求只携带动作、会话、交付、图块、版本和原始行号。改选、关闭或卸载时取消旧请求。没有回查动作的消息仍支持本地图表操作。

表头由动作中的 `metric` 决定。`cpu` 对应 CPU 均值，`memory` 对应内存均值。旧的单设备附件未携带该字段时按 CPU 展示，无法识别的值会停用回查。浏览器不向查询端传入目标、指标或分类名称。

## 行为

交互附件可包含 `manifest.version = 1`。按图表编号匹配的 `blocks` 会列出基础操作、自动推导与显式声明的动作及不可用原因。只将这些内容用作说明。图表联动还需核对双方的绑定、分类和目标，跨维度条件叠加。同一条回答中的每张表独立处理分页、排序、列筛选和搜索。设备与站点明细使用 `nextId`、`previousId` 和 `childrenId` 请求相邻页或下一层。

- 模型侧：普通 user 消息，正文进入上下文；外置模式的附件内容由客户端加载
- 外置模式：同源请求携带会话凭据；显示加载与失败状态，失败不回退为另一份正文
- 界面侧：淡色卡片、来源标签、圆角背景，不折叠
- 没有这类消息的会话里不渲染任何内容

客户端认领该事件时使用独占匹配，因此同一条消息不会再生成默认的隐藏上下文行。

## 为什么需要独立客户端包

DSH 默认把非 `source.kind === 'user'` 的用户消息归为上下文，而可见性策略隐藏普通上下文行。要让它出现在对话流里，必须由客户端注册自己的对话节点。浏览器侧只有一个应用实例，客户端插件是 profile 级的，不能像宿主工具那样按 preset 隔离。

## 加载形态

包同时声明：

```json
"dsh": {
  "bundle": { "patch": "./cordis.patch.yml" },
  "client": { "inject": [...], "platform": "web" }
}
```

客户端模块只扫描 profile 层的 loader entry，因此这个包必须列进 profile 的 `dsh.profile.bundles`；preset 里挂载的插件不会被扫描到。

## 依赖

客户端只 `require` 宿主模块图注入的包（`react`、`@deepseek-ai/dsh-client-ui-primitives` 等），其余依赖一律在构建期打包。`scripts/pack.mjs` 会拒绝清单外的 `require`。

## 安装

源码是 `src/*.ts`，`node build.mjs` 用 Node 的类型剥离生成 `lib/*.js`；产物不进入版本控制。类型检查用包自己的 TypeScript：`pnpm run typecheck`。

仓库根目录的 `just deploy <PORT>` 会构建并安装这个包，把 `lib/` 与 patch 复制到独立部署目录，写入 profile 依赖并加入 bundles。已有构建产物可使用 `just install-profile` 安装。
