# 趋势、柱条和面积图的数据形态

## 采样趋势
折线图可接收 500 行。透视时 `max_rows` 约束所有序列合并后的不同横轴值数量，超过就会执行失败。分组透视的两轴必须能唯一确定一组。最直接的写法是只按这两轴分组，投影两轴和一个值。展示名可通过 `lookup!` 按序列键查找，无需把显示字段加入分组。

## 趋势图按窗口排名选线

用 `pivot` 按窗口度量选线时，可写 `rank_columns: [desc(window_measure($.rate)), asc($.key)]`。`rate` 是投影值，`key` 是序列键，`max_columns` 指定保留的序列数。

若先按「接口 × 小时」分组，再投影 `rate: avg(原始采样)`，图上每个点是该小时的均值。`window_measure($.rate)` 复用这个 `avg`，按接口对整个窗口的有效原始采样重新求均值并排名。若另查有界图例表，也按整个窗口的原始采样求均值，沿用相同的筛选条件和并列规则。

接口趋势使用接口 ID 作为 `pivot` 的序列键和排名并列键。图例可以从同口径的有界接口表读取。该表将接口 ID 投影为非空的 `value`，并投影非空文本列 `device` 和 `iface`。在图表中配置 `value_labels: {port: $.port.lookup!(picked, ["device", "iface"])}`，图例便会显示「设备 / 接口」。省略列名数组时读取 `label` 列。每个键只可出现一次，未匹配的序列默认显示原值。

使用 `rank_columns: [desc(first_last_decline($.value)), asc($.series)]` 时，按每条序列的首个有效值减末个有效值排名。只选降幅为正的序列，并列按序列键升序。入选后仍展示该序列的全部坐标，缺采点留空。

`Table(data = pivot_result)` 的列由 Pivot 生成，`spec` 支持 `title` 和行索引的时间格式。若索引为 `$.day`，表格和折线图可共用 `formats: {day: date_format}`。

## 柱条图：数据形态与可加和性

| 目标 | 数据形态 | 映射配置 | 堆叠 |
| --- | --- | --- | --- |
| 同一指标按类别比较，如两周各类别的条数 | 长表：week、category、count，每行一个周与类别组合 | GroupedBarChart 的 series:$.category | 指标允许 Sum 时选择 StackedBarChart |
| 多个独立指标并列，如每周指标甲、乙、丙 | 宽表：week、metric_a、metric_b、metric_c，每行一周 | MultiBarChart 的 metrics 列表 | 独立指标只并列展示 |

长表中所有 value 共用一个字段类型，series 列的取值决定分组。宽表中各数值列保留独立业务类型，列的身份决定序列。不能为适配长表而剥离不同指标的业务类型或强行 union_all。

### 长表：同一指标按类别分组或堆叠

输入例如：

| week | category | count |
| --- | --- | --- |
| 前一周 | 甲类 | 12 |
| 前一周 | 乙类 | 30 |
| 后一周 | 甲类 | 15 |
| 后一周 | 乙类 | 24 |

```text
StackedBarChart(data = category_counts, spec = {
  category:$.week,
  series:$.category,
  value:$.count,
  mode:StackMode::Absolute
})
```

GroupedBarChart 并列比较；StackedBarChart 的 mode 默认为 StackMode::Absolute，保留绝对规模；StackMode::Percent 展示类别内部构成比。堆叠必须允许 Sum，Percent 和 Ratio 本身不可加总；MultiBarChart 的独立指标只并列。

### 宽表：独立指标并列

输入例如：

| period | metric_a | metric_b | metric_c |
| --- | --- | --- | --- |
| 前一周 | 42.1 | 61.3 | 96.8 |
| 后一周 | 45.2 | 59.6 | 97.1 |

MultiBarChart 使用 metrics 列表，每个数值列对应一个序列，各列保留自身业务类型。共用数值轴的序列必须显式声明相同单位，只并列展示，并在输入计划中排序。

```text
answer tree! {Answer [MultiBarChart(data = weekly, spec = {
  category:$.period,
  metrics:[
    {value:$.metric_a,label:"指标甲",unit:"%"},
    {value:$.metric_b,label:"指标乙",unit:"%"},
    {value:$.metric_c,label:"指标丙",unit:"%"}
  ]
})]};
```

## 折线与面积图

LineChart 和 AreaChart 从字段类型推导横轴，可用 `x_axis` 配置 `Axis::Time`、`Axis::Category` 或 `Axis::Value` 显式选择；可选 connect_nulls。AreaChart 使用 `stack` 配置，可选 `Stack::None`、`Stack::Total` 或 `Stack::Percent`；堆叠要求指标允许 Sum。适用的图表支持 second:{value:$.other,label:"...",unit:"...",kind:"line"} 和 marks:[{value:80.0,label:"阈值"}]。

LineChart 使用 series 列表（而非 metrics），例如：

```text
LineChart(data = daily, spec = {
  x:$.day,
  series:[
    {value:$.metric_a,label:"指标甲",unit:"%"},
    {value:$.metric_b,label:"指标乙",unit:"%"}
  ]
})
```

不同业务类型可以共用展示单位一致的数值轴，无需转成长表或剥离类型。各列按自身 presentation 转换到展示尺度，例如 Ratio 与 Percent 都显示为百分比；空值默认断开折线，可用 connect_nulls:True 连线。宽表多序列共用一个数值轴，不能同时声明 second。

单次 query_remote! 能投影出各指标时直接使用该宽表。类别分组使用 GroupedBarChart 或 StackedBarChart 的 series:$.group、value:$.value 长表形式。
