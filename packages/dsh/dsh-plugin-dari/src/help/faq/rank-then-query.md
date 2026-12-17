# 怎样先取榜单再查询明细？

先计算完整口径下的榜单，再在第二个远端查询中以榜单的设备身份筛选明细。以下示例假设两份数据集发布了共同的完整设备身份，榜单每设备一行。

```dari
data ranked = query_remote! {
    let d = from(demo::Device::SOURCE);
    let rows = d |> project({device: d.id, score: d.score});
    rows |> order_by(desc(rows.score), asc(rows.device)) |> top(10)
};

data details = query_remote! {
    let e = from(demo::Event::SOURCE);
    let rows = e |> project({device: e.device_id, event: e.id, ts: e.ts});
    let selected = rows |> filter(exists(ranked));
    selected |> order_by(desc(selected.ts), asc(selected.event)) |> top(50)
};
```

`exists(ranked)` 保留匹配榜单身份的事件，并保持事件粒度。需要带出榜单分数时，可改用 `connect(deny_none(ranked))`，此时模型须能证明榜单匹配键唯一。榜单限行只限定设备数量，明细查询仍需自己的结果上界。见 `ops::top`、`ops::filter`、`faq::INTERMEDIATE_QUERY`。
