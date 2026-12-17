# 如何按整体均值筛选各行？

先投影需要比较的数值，再在同一份结果上计算阈值。下面保留高于整体均值的行，空值不参与均值，比较为空的行被排除。

```dari
rows |> filter(deny_none(rows.value > avg(rows.value)))
     |> order_by(desc(rows.value)) |> top(10)
```

`avg(rows.value, rows.device_id)` 计算各设备自己的阈值。要保留全部并列最大行，可比较 `rows.value == max(rows.value)`。数值类型须支持对应聚合。详见 `ops::filter` 和 `ops::avg`。
