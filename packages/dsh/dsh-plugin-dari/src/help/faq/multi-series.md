# 如何用长表、宽表或透视结果绘制多系列图？

## 怎样从按接口和时间分组的结果绘制多条趋势线？

按横轴和序列键分组，投影两轴与一个指标，再用 `pivot` 生成多序列趋势。全量展示和按窗口选线的语法见 `ops::pivot`，展示上界见 `syntax::query_remote!`。

接口趋势可用接口 ID 标识序列，再用 `value_labels: {port: $.port.lookup!(picked, ["device", "iface"])}` 显示「设备 / 接口」。`picked` 是有界标签表，将接口 ID 投影为唯一、非空的 `value`，设备和接口名为非空文本列。省略列名数组时读取 `label` 列。

`Table(data = pivot_result)` 最多展示 110 行和 12 个数据列。列由透视结果生成，`spec` 支持 `title` 和行索引的时间格式。若索引为 `$.day`，表格和折线图可共用 `formats: {day: date_format}`。

## 什么时候用长表，什么时候用宽表？

| 目标 | 数据形态 | 映射配置 | 堆叠 |
| --- | --- | --- | --- |
| 同一指标按类别比较，如两周各类别的条数 | 长表：week、category、count，每行一个周与类别组合 | GroupedBarChart 的 series:$.category | 指标允许 Sum 时选择 StackedBarChart |
| 多个独立指标并列，如每周指标甲、乙、丙 | 宽表：week、metric_a、metric_b、metric_c，每行一周 | MultiBarChart 的 metrics 列表 | 独立指标只并列展示 |

长表中所有 value 共用一个字段类型，series 列的取值决定分组。宽表中各数值列保留独立业务类型，列的身份决定序列。多种业务指标可直接以宽表交付。

## 怎样堆叠同一指标的多个分组？

```dari
StackedBarChart(data = category_counts, spec = {
  category:$.week,
  series:$.category,
  value:$.count,
  mode:StackMode::Absolute
})
```

改用 `figures::GroupedBarChart` 可保留各组的独立柱条。堆叠值的类型和模式见 `figures::StackedBarChart`。

## 怎样并列比较多个独立指标？

MultiBarChart 使用 metrics 列表，每个数值列对应一个序列，各列保留自身业务类型。共用数值轴的序列必须显式声明相同单位，只并列展示，并在输入计划中排序。

```dari
answer tree! {Answer [MultiBarChart(data = weekly, spec = {
  category:$.period,
  metrics:[
    {value:$.metric_a,label:"指标甲",unit:"%"},
    {value:$.metric_b,label:"指标乙",unit:"%"},
    {value:$.metric_c,label:"指标丙",unit:"%"}
  ]
})]};
```

## 怎样在一张折线图中展示多个独立指标？

宽表折线图使用 `series` 列表。

```dari
LineChart(data = daily, spec = {
  x:$.day,
  series:[
    {value:$.metric_a,label:"指标甲",unit:"%"},
    {value:$.metric_b,label:"指标乙",unit:"%"}
  ]
})
```

不同业务类型可以共用展示单位一致的数值轴，无需转成长表或剥离类型。各列按自身 presentation 转换到展示尺度，例如 Ratio 与 Percent 都显示为百分比。横轴和展示尺度见 `syntax::formats`，折线配置见 `figures::LineChart`。
