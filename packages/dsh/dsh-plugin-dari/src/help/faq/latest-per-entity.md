# 怎样取每个设备的最新采样？

先投影设备身份、采样时间、并列次键和观测值，再在每个设备内按时间取首行。以下示例使用模型发布的完整非空设备身份 `device_id`，并假设 `slot_id` 可以确定同一设备、同一时刻的采样顺序。

```dari
data latest = query_remote! {
    let sample = from(demo::Sample::SOURCE);
    let rows = sample |> project({device: sample.device_id, ts: sample.ts, slot: sample.slot_id, value: sample.value});
    let picked = rows |> top_per(rows, desc(rows.ts), asc(rows.slot), 1);
    picked |> order_by(asc(picked.device)) |> top(50)
};
```

先排名再筛选观测值，得到最新采样中有观测值的设备。先用 `is_some` 筛选观测值再排名，得到每个设备的最新有效采样。示例末尾最多返回 50 个设备。需要返回全部设备时，须能证明设备数满足结果上界，或为完整结果安排可验证的后续处理。见 `ops::top_per`、`ops::filter`。
