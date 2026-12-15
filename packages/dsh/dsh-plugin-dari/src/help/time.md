# 本地时间计算

顶层 `data` 和 `do` 可计算时间边界。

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

对 `DateTimeUtc` 采样字段使用半开区间 `ts >= start_at && ts < end_at`。若模型的采样字段为 `EpochMillis`，端点选 `.epoch_millis`。按小时统计时，用模型发布的小时桶作为分组键。

## 时间上下文与转换

顶层 `data ctx = context! { now: Context::Now, tz: Context::ClientTz };` 选择同次执行的固定上下文快照，类型为 Schema({now:EpochMillis,tz:TimeZone})。字段名可自定，仅读声明项；ClientTz 缺失或无效即报错。

时间转换用 to_epoch_millis(t)、to_datetime_utc(t)、to_datetime_tz(t,ctx.tz)，地区参数为 TimeZone；DateTimeTz 保留偏移和 IANA 时区。EpochMillis 可加减整数毫秒偏移，两个 EpochMillis 相减得到 Int 时长。时间比较、排序按瞬时值进行，日历分桶使用远端计算分册中的 calendar_bucket，时间显示见图表分册的“时间展示”。

time_windows({epoch_millis:ctx.now,time_zone:ctx.tz},{unit:TimeUnit::Day,count:3,mode:WindowMode::Complete}) 返回从早到晚的窗口。unit 为 TimeUnit 的 Minute、Hour、Day、Week、Month、Quarter 或 Year，mode 为 WindowMode 的 Complete、Current 或 Rolling，均须检查期确定。每项含 label、zone、start 和 end；边界含 epoch_millis、date_time_utc 和 rfc3339。参数可写 windows[0].start.epoch_millis；窗口为 [start,end)。 Minute 和 Hour 使用固定经过时长。Complete 和 Current 从当前本地分钟或小时边界向前计算，Current 包含当前窗口。Rolling 以捕获的当前时刻为终点。分钟和小时标签带时区偏移，便于区分夏令时回拨时重复的本地时间。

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

LocalDate("2026-02-01") 表达日期，TimeZone("Asia/Shanghai") 表达固定时区。CalendarUnit 为 Year、Quarter、Month、Week 或 Day；Weekday 为 Monday 到 Sunday，默认 Monday；DateOverflow 为 Reject 或 Clamp，默认 Reject。使用 Type::Variant 枚举符号，不使用字符串单位。

`calendar_floor`、`calendar_ceil`、`date_of` 和 `shift_date` 返回 LocalDate；`calendar_period`、`date_range` 和 `shift_dates` 返回 DateRange；at_zone(DateRange,TimeZone) 与 time_range(instant,instant) 返回 TimeRange。`calendar_floor`、`calendar_ceil` 和 `calendar_period` 接收日期、单位及可选 Weekday；`shift_date` 和 `shift_dates` 接收日期或区间、单位、移动数量及可选 DateOverflow。date_of 接收瞬时值和 TimeZone；单参数 date_of(zoned) 要求 DateTimeTz，使用其自带地区。LocalDate 是无时刻的日期，不做时区转换。`intersection` 和 `overlaps` 接收同类区间；contains 接收区间和端点；is_empty 判断空区间。

区间端点为 `.start` 和 `.end`，DateRange 端点为 LocalDate，TimeRange 端点为 EpochMillis。统一使用半开区间，空区间有效，逆向区间报错；普通对象不能冒充区间。日期转瞬时值必须显式指定时区，月末收敛必须显式选择 Clamp。这些日历准备函数在顶层 `data` 或 `do` 中运行。地区日历分桶见 `help::REMOTE_TIME`。

按地区日历计算日、周、月的起止端点，再分别传入查询；跨日区间不要用固定 86400000 毫秒推算，以保留夏令时等地区规则。
