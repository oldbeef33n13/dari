# 如何保留计数为零的实体？

先按实体身份汇总记录，再把每个实体至多一行的计数接回台账。`events` 是已关联到台账身份 `owner` 的记录，`entities` 保留同一完整身份。下面以单列身份为例。

```dari
let grouped = events |> group_by(owner);
let counts = grouped |> project({id: grouped.id, n: count()});
let joined = entities |> connect(allow_none(counts));
joined |> project({id: joined.id, n: joined.n |> unwrap_or(0)})
```

直接展开可选关联时，`count()` 会计入无匹配的占位行。只统计匹配记录可用 `count(peer.id)`。按枚举补齐缺档用 `ops::include_empty`。
