# 如何按实体分组并显示名称？

对输入中的实体节点分组，投影完整身份及其决定的名称。同名不同身份各占一行。

```dari
let grouped = events |> group_by(owner);
let rows = grouped |> project({id: grouped.id, name: grouped.name, n: count()});
rows |> order_by(desc(rows.n)) |> top(10)
```

示例中 `owner` 已由 `events` 引入，且模型发布了单列身份 `id`。复合身份须逐列投影。若输入保留未匹配的实体，按业务口径将键写为 `allow_none(owner)` 或 `deny_none(owner)`。详见 `ops::group_by`。
