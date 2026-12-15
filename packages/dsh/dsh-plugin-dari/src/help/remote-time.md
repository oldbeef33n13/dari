# 远端地区分桶和两期比较

用 `help::TIME` 在顶层计算完整小时或自然日窗口，再用窗口端点筛选原始采样。按小时聚合使用模型发布的小时键。

按实体计算当地日均值时，在 `group_by` 中声明实体身份和 `calendar_bucket(sample.ts, CalendarUnit::Day, ctx.tz)`，再用 `avg(采样列)` 计算。随后可按实体再次分组，用 `max(日均值)` 取得窗口内的最大日均值。

两期比较可绑定 `let populations = l |> pair(r) |> ...; let output = populations |> project({...});`，使用 `l |> pair(r)`，两端分别声明独立节点及 Relation，用 filter 划定各期输入，再以 `group_by({before:l,after:r})` 声明对齐身份。每端投影一个度量；`order_by(desc(growth_rate(output.after,output.before)))`、difference、ratio 在数据库内比较并排名，最后用 top 或 truncate。增长率分母非正或比率分母为零时不参与对应排名。多个指标的劣化比较可以分别排名。需要统一排名时，先确定各指标共用的比较口径。

`utc_bucket(value, CalendarUnit::Day)` 支持 DateTimeUtc → DateTimeUtc，Option 输入保留 Option。单位为静态 `CalendarUnit::Year`、`CalendarUnit::Quarter`、`CalendarUnit::Month`、`CalendarUnit::Week` 或 `CalendarUnit::Day`，周固定从周一 UTC 00:00 开始，不接收时区、字符串单位或隐式 EpochMillis。

在远端查询中，将分桶表达式作为 `group_by` 的键，再投影分组键和聚合结果。

```dari
data rows = query_remote! {
    let a = from(demo::Sample::SOURCE);
    let grouped = a |> group_by({day: utc_bucket(a.ts, CalendarUnit::Day)});
    let daily = grouped |> project({day: grouped.day, value: avg(a.metric)});
    daily |> order_by(asc(daily.day)) |> top(100)
};
```

EpochMillis 先显式 to_datetime_utc，再 utc_bucket；远端转换源须为直接 EpochMillis 或 DateTimeUtc 维度，也可单独投影转换结果。数据库按桶聚合，保留来源可空性，不补空桶、不增加指标聚合权限。

`calendar_bucket(value, CalendarUnit::Day, zone)` 在 `query_remote!` 中按地区日历分桶，value 为 DateTimeUtc，zone 为非空 TimeZone，结果为 DateTimeUtc，保留输入时间的可空性。支持 Year、Quarter、Month、Week 和 Day，周从周一开始。EpochMillis 来源显式使用 to_datetime_utc 转换。

```dari
data ctx = context! { tz: Context::ClientTz };
data daily = query_remote! {
    let a = from(demo::Sample::SOURCE);
    let grouped = a |> group_by({day: calendar_bucket(a.ts, CalendarUnit::Day, ctx.tz)});
    let daily = grouped |> project({day: grouped.day, value: avg(a.metric)});
    daily |> order_by(asc(daily.day)) |> top(100)
};
```

固定地区用 `TimeZone` 显式指定，例如 `data zone = TimeZone("America/New_York");`。示例使用 `America/New_York` 演示语法；实际地区应来自用户要求或上下文，不能从示例推定。远端 zone 须为非空 TimeZone 参数，普通 String 成员不是地区身份。模型决定日历语义，适配 PostgreSQL 和 SQLite；分桶键用于分组，筛选边界用 `DateRange` 和 `at_zone`。无效地区报错，无默认时区回退；DateTimeLocal 和固定时长分桶尚未提供。

## 按窗口起点分桶

`group_by({slot: deny_none(fixed_bucket(t, start, 3600000, 24))})` 从 `start` 起每小时分一桶，返回桶起点。时间列和起点均用 DateTimeUtc，起点为非空参数。宽度（毫秒）和桶数为正整数字面量。每桶左闭右开，空时间和窗口外的行得到空键。`deny_none` 排除这些行，`allow_none` 将其合为一组。空桶不会生成记录。支持 SQLite 和 PostgreSQL。
