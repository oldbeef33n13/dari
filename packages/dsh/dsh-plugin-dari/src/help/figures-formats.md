# `format` 与 `formats`

比例类型的显示遵循模型发布的 presentation：Percent(12) 和 Ratio(0.12) 都显示为 12%。UseValue 和表格自动附加百分号；图表将数值映射到百分比显示尺度，并在轴上声明单位。原始数据与运算尺度保持不变，不需要手写乘以 100。value_min 等坐标轴配置使用显示尺度；显式 unit 必须与类型显示单位一致。SVG 的内嵌 CSV 保留原值，spec.presentation 记录相应列的显示倍率和后缀。

数值默认最多两位小数并去尾零；Int 完整显示。图表及 Table 可设 `spec.precision: 3`，UseValue 可设 `precision = 3`。精度为静态整数 0..12，显式配置，优先于模型发布的展示精度，模型默认优先于系统默认。轴刻度、数值标签及提示框使用同一规则，Percent 和 Ratio 自动显示百分号；几何计算、排序及 SVG 内嵌输入保留原值。百分比堆叠在最终显示时舍入。

普通表格的数值列换算见 `figures::Table`。排序沿用输入表顺序，空值留空。

## 时间展示

计算值与展示解耦：EpochMillis 和 DateTimeUtc 表达确定时刻，DateTimeTz 为同一时刻附带地区时区；LocalDate 只有日历日期，不参与时区转换。显示格式不改变原值、类型、分组或排序。不要截取 UTC 字符串来获得本地日期。

```dari
data ctx = context! { now: Context::Now, tz: Context::ClientTz };
data date_format = { time_zone: ctx.tz, date_style: DateStyle::Date };
data local_now = to_datetime_tz(ctx.now, ctx.tz);
data today = date_of(local_now);
answer tree! { Answer [
    UseValue(ref = ctx.now, format = date_format),
    UseValue(ref = local_now),
    Table(data = daily, spec = { formats: { day: date_format } }),
    LineChart(data = daily, spec = {
        x: $.day, value: $.value,
        formats: { day: date_format }
    })
] };
```

示例中的 daily 是先前取得的有界表，day 为 EpochMillis、DateTimeUtc 或 DateTimeTz，value 为数值指标。`formats` 的键为输入字段名，UseValue 的 `format` 使用同一配置。time_zone 接受非空 TimeZone（如 ctx.tz 或预先构造的 TimeZone），date_style 使用 `DateStyle::Date`、`DateStyle::DateTime` 或 `DateStyle::Time`。配置结构和枚举在检查期确定；time_zone 的类型在检查期校验，实际地区值来自本次执行的缓存数据节点。

未指定格式时，EpochMillis 和 DateTimeUtc 明确按 UTC 展示；DateTimeTz 按自身地区展示。默认 DateTime 显示日期、时分秒、实际 UTC 偏移和地区名，以区分夏令时回拨的重复时刻。Date 只显示 YYYY-MM-DD；Time 只显示 HH:mm:ss。LocalDate 原样显示 YYYY-MM-DD，不接受 time_zone 或非 Date 的 date_style。空值保留为空，不伪造日期，不采用服务器默认时区。

LineChart 和 AreaChart 从字段类型推导横轴：三种时刻类型为连续时间轴，LocalDate 或 String 为类别轴，普通数值为数值轴。需要显式选择时，可将 `x_axis` 设为 `Axis::Time`、`Axis::Category` 或 `Axis::Value`；Time 要求时刻类型，Value 要求数值。轴标签、axis pointer、tooltip 与交付数据采用同一时间格式；原始输入仍保留在 SVG 元数据。DateTimeTz 连续轴包含不同地区时必须显式指定统一 time_zone。显式长表多序列的类别轴格式若把不同瞬时值压成同一标签会报错，避免坐标歧义；单序列与宽表多序列仍逐行保留重复标签。

本地日期计算见 `ops::date_of`，地区日历分桶见 `ops::calendar_bucket`。
