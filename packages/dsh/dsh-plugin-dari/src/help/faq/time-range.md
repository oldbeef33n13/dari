# 怎样取完整小时、滚动窗口或当地自然日？

## 最近 24 个完整 UTC 小时

```dari
data ctx = context! { now: Context::Now };
data windows = time_windows(
    {epoch_millis: ctx.now, time_zone: TimeZone("UTC")},
    {unit: TimeUnit::Hour, count: 24, mode: WindowMode::Complete}
);
data start_at = windows[0].start.date_time_utc;
data end_at = windows[23].end.date_time_utc;
```

对 `DateTimeUtc` 采样字段使用半开区间 `ts >= start_at && ts < end_at`。若模型的采样字段为 `EpochMillis`，端点选 `.epoch_millis`。按小时分组见 `ops::time_bucket`。

滚动 7×24 小时是一个区间，可用 `time_range(ctx.now - 604800000, ctx.now)`。若已明确选用 `time_windows` 的多个连续窗口，整个范围取首项的 `.start` 和末项的 `.end`。单项索引只取一个窗口。

昨天按客户端当地日取值时，使用 `at_zone(calendar_period(shift_date(date_of(ctx.now, ctx.tz), CalendarUnit::Day, -1), CalendarUnit::Day), ctx.tz)`。`date_range(d, d)` 是空的半开区间。

## 日历区间

在顶层 data 或纯 do 中准备日历区间，向远端查询传递标量端点：

```dari
data ctx = context! { now: Context::Now, tz: Context::ClientTz };
data window = do {
    let today = date_of(ctx.now, ctx.tz);
    let dates = calendar_period(today, CalendarUnit::Day);
    let day = at_zone(dates, ctx.tz);
    time_range(day.start, ctx.now)
};
```

这里的“今天截至查询时刻”取当地零点到 `ctx.now`。完整自然日的结束端点 `day.end` 是次日零点。

跨日时按当地日历计算边界，夏令时可能使一天长于或短于 24 小时。见 `ops::time_windows`、`ops::at_zone`。
