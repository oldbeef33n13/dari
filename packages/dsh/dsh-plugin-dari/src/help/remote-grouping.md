# 远端分组和显式聚合

远端行投影、分组键及聚合结果可用 `case_when(条件, 真值, 假值)`。条件须为 `Bool`，可空比较用 `|> unwrap_or(False)` 表示空值不匹配。两支须为同一业务类型，任一分支可空时保留可空性。按枚举归类时可写 `case_when((rows.kind == demo::Kind::B) |> unwrap_or(False), demo::Kind::A, rows.kind)`。

`min`、`max` 也可用于时间列，保留时间类型。无有效值时结果为空。

投影和排名保留唯一完整非空身份时可用 `group_by(rows)`。关联后可指定其中一侧，如 `linked |> group_by(parents)`。投影时引用分组键当前的列名。

单列 `group_by(rows.kind)` 等价于 `group_by({kind:rows.kind})`。用 `group_by({...})` 声明分组键，再在 `project` 中用 `count()`、`count(列)`、`count_if(条件)`、`avg(列)`、`min(列)` 或 `max(列)` 计算。空键 `group_by({})` 聚合全部匹配行。`count()` 统计输入行，`count(列)` 统计非空值。`count_if` 比较输入列和同类型参数，可空比较用 `(比较式) |> unwrap_or(False)`。排序和限行作用于聚合结果。

```dari
data rows = query_remote! {
    let a = from(demo::Item::SOURCE);
    let grouped = a |> group_by({category: a.category});
    let output = grouped |> project({category: grouped.category, total: count()});
    output |> order_by(desc(output.total)) |> top(10)
};
```

数据集的 `info` 会列出模型发布的维度及完整键。复合维度用一个键对象表达，内层列名供后续投影引用。可空复合维度在整个键外选择 `deny_none` 或 `allow_none`。

```dari
data counts = query_remote! {
    let events = from(demo::Event::SOURCE).as!(e);
    let grouped = events |> group_by({
        subject: deny_none({kind: e.subject_kind, id: e.subject_id})
    });
    let totals = grouped |> project({kind: grouped.kind, id: grouped.id, n: count()});
    totals |> order_by(desc(totals.n)) |> top(5)
};
```

`deny_none` 在聚合前剔除任一键分量缺失的输入行。`allow_none` 将缺失的整个维度合为一个空值，输出各分量均为空。若同时添加另一独立维度，空值组仍按该维度细分。示例中的数据集及维度成员以实际模型的 `info` 为准。

在同一个 `query_remote!` 中，已投影的分组结果也可以接 `group_by` 和 `project`，再排序限行。例如先投影每台设备的自然日和日均值，再按设备分组，用 `avg(daily.daily_rate)` 对日均值取等权平均，最后 `order_by(...)` 接 `top(5)`。若要统计有效日数，在第一次分组前筛掉空采样。 分组投影也支持 `count_distinct(input.column)`，按组对已投影的列去重计数，忽略空值。

只按模型身份分组时可用 `group_by(node)`，见 `help::REMOTE_IDENTITY`。

## 按整体均值筛选投影结果

在同一个远端查询里，先投影每个设备的窗口均值为 `rows.cpu`，再写 `rows |> filter(rows.cpu > avg(rows.cpu)) |> order_by(desc(rows.cpu), asc(rows.id)) |> top(100)`。阈值使用同一份投影结果，空值不参与均值计算，默认排除比较结果为空的行。也可用 `deny_none(比较式)` 显式排除，或用 `allow_none(比较式)` 保留。需要总数时可用 `truncate(n)`。

投影后可用 `rows |> filter(rows.value == max(rows.value))` 保留全部并列最大行。相对筛选支持列类型允许的 `min`、`max`、`avg`、`sum`，保留原行粒度。第二个参数指定分区，例如 `rows |> filter(rows.value > avg(rows.value, rows.device_id))` 在各设备内比较。

关联后按展开的行计数。用 `allow_none` 保留无匹配主体时，`count()` 会计入占位行，`count(子项.id)` 只计非空行。若同一子项出现多次，按单列身份去重用 `count_distinct(子项.id)`。

同组聚合可直接组合，例如 `ratio(count_if(条件), count())` 表示组内占比。跨组占比先单独求总数，用 `into_opt()` 和 `map_opt(total, $.n)` 取得标量作分母。同组的两个 `count()` 都只统计当前组。

单个无载荷枚举维度可在分组投影后接 `include_empty()`。投影包含枚举键和 `count`、`count_if` 或 `count_distinct`，缺档计 0。空键按原有空值策略保留或排除。按实体补零见 `help::REMOTE_IDENTITY`。

```dari
let g = events |> group_by({kind: deny_none(events.kind)});
let counts = g |> project({kind: g.kind, n: count()}) |> include_empty();
```
