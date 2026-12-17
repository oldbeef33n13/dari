# 如何按当地钟点、星期或月份跨周期对齐？

用 `ops::time_bucket` 的 HourOfDay、DayOfWeek 或 MonthOfYear 生成周期内位置。

逐日比较同一钟点时同时保留日期和钟点。只按钟点分组会把各日同一钟点的采样合并，夏令时回拨的重复钟点也归入同一组。

```dari
data ctx = context! { tz: Context::ClientTz };
data rows = query_remote! {
    let a = from(demo::Sample::SOURCE);
    let g = a |> group_by({
        day: time_bucket(a.ts, BucketUnit::Day, ctx.tz),
        hour: time_bucket(a.ts, BucketUnit::HourOfDay, ctx.tz)
    });
    let hourly = g |> project({day:g.day, hour:g.hour, value:avg(a.metric)});
    hourly |> order_by(asc(hourly.day), asc(hourly.hour)) |> truncate(100)
};
```

同一时间列的周期位置可用有限值域证明组数。加上日期后还需约束日期范围。缺采的桶没有记录。
