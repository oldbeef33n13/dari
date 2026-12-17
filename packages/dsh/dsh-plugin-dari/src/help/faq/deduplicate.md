# 如何按输出行或身份去重？

整行去重时，先投影参与去重的列，再去重和限行。

```dari
let output = rows |> project({id: rows.device_id});
output |> distinct() |> order_by(asc(output.id)) |> top(10)
```

若只需统计不同的非空身份数，可用 `output |> count_distinct(output.id)`。复合身份可先按完整模型身份分组，再对分组结果计行数。详见 `ops::distinct`、`ops::count_distinct` 和 `ops::group_by`。
