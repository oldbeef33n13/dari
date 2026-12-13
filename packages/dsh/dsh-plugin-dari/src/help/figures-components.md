# 图表组件与通用配置

| 组件 | 主要映射 |
| --- | --- |
| BarChart | category 类别，value 数值，颜色按类别 |
| GroupedBarChart | 长表：category 类别，series 分组列，value 同一指标，并列展示 |
| MultiBarChart | 宽表：category 类别，metrics 独立指标列表，各列保留业务类型 |
| StackedBarChart | 长表：category 类别，series 分组列，value 必须允许 Sum |
| LineChart 和 AreaChart | x 横轴，value 数值，按字段类型推导横轴，可选 series |
| PieChart | x 类别，value 数值，可选 donut |
| ScatterChart | x 与 value 数值，可选 size |
| Histogram | value 原始观测值，可选 bins（1..200） |
| BoxPlot | x 类别，value 原始观测值 |
| Heatmap | x 与 series 为两维类别，value 数值 |
| RadarChart | x 指标，series 比较对象，value 数值，至少三个指标 |
| Sankey | x 起点，series 终点，可选 value 权重 |
| NetworkGraph | x 起点，series 终点，可选 value 权重；额外 nodes = 节点表，节点至少含 id 和 depth |
| Gauge | x 名称，value 为 0..100 的百分数 |
| Table | 可选 columns 字段选择数组、labels 表头映射 |

模型或配套展示字典已发布双语名称时，Table 的直接投影和 `to_datetime_utc` 时间列自动继承字段名。普通明细直接投影业务字段，保留原值。展示层按字段处理枚举、百分比、单位换算、小数位和时间，不必重复编写映射、手动乘 100 或拼接单位。用户指定表头、枚举或时区时，可用 `labels`、`value_labels`、`formats` 覆盖对应列。派生指标需自行命名，过滤和排序仍使用原始字段与枚举值。

## 通用配置

配置字段统一采用 snake_case，组件、类型和枚举成员采用 PascalCase。

图表共同配置：title、x_label、value_label、unit、style:{labels:True,colors:["#..."],sort:"none"}、layout:{label_font:12,title_font:16,slant_ticks:False,tick_count:8}。这些字段的适用范围仍由组件校验。柱条图的行高由字体驱动，不需手调画布高度。BarChart 不接纳 series；同一指标分组使用 GroupedBarChart，独立指标使用 MultiBarChart，按组加和使用 StackedBarChart。四者均以 category 映射类别；`orientation` 可选 `Orientation::Horizontal` 或 `Orientation::Vertical`，默认为 Vertical。

类别标签逐项显示，长名称和图例按完整文本换行；渲染层按换行数预留空间，不默认抽样、隐藏重叠类别或截断名称。单序列柱条图、折线图、面积图、饼图和散点图逐行保留数据；标签可以重复，标签不是行身份。MultiBarChart 与宽表多序列折线图也保留每个原始行的身份。

显式长表序列、Heatmap 和 RadarChart 按类别与序列坐标对齐，每个坐标须唯一；重复坐标报错，由输入计划明确聚合或补充身份。Sankey 和 NetworkGraph 逐行保留平行边，NetworkGraph 节点 id 须唯一。Histogram 的分桶计数、BoxPlot 的分布统计和显式堆叠按组件声明计算；除此之外，渲染层不自动聚合、去重、覆盖或挑选输入行。

四种柱条图的 value_min 可设置轴基线，例如 99.0；条形或柱形上的标注仍是原始数值。图表和 Table 接受空结果并显示“无数据”，Table 保留表头。表格 labels 例如 {label:"类别",value:"数值"}，columns 决定列顺序，例如 [$.label,$.value]，也接受字符串列名。SVG 内嵌最终图表输入的 CSV 和 spec，报告保留这些信息。

表格单元格、分类轴、饼图扇区和系列图例可以使用 `spec.value_labels`。例如 `value_labels: {cls: $.cls.lookup!(class_labels) |> unwrap_or("其他")}`。分类和系列按原始值对齐，同名标签可以同时显示。

## 分类标签示例

远端按封闭枚举分类统计，并按数量降序展示完整分组。枚举能证明结果符合展示上界时，可省略限行。需要取前 N 且数量可能并列时，追加模型发布的稳定排序键。饼图直接使用查询结果。分类标签在图表的 `spec.value_labels` 中映射。

```dari
data class_rows = query_remote! {
    let a = from(demo::Items);
    let grouped = a |> group_by({cls: a.category});
    let output = grouped |> project({cls: grouped.cls, total: count()});
    output |> order_by(desc(output.total))
};

data class_labels = [
    {value: demo::Category::A, label: "甲类"},
    {value: demo::Category::B, label: "乙类"}
];

answer tree! {
    Answer [
        PieChart(data = class_rows, spec = {
            x: $.cls,
            value: $.total,
            value_labels: {cls: $.cls.lookup!(class_labels) |> unwrap_or("未标注分类")}
        })
    ]
};
```

同一配置也适用于表格单元格、分类轴和系列图例，原值保留其身份与排序。键使用输入字段的业务类型并保持唯一，展示标签为静态文本。未命中时可用 `unwrap_or` 给出文本兜底，也可沿用原值的显示。

Table 的列配置写 spec = {columns:[$.label,$.n]}，也接受字符串列名列表 ["label","n"]；裸标识 [label,n] 表示静态绑定引用。spec 的结构、字段选择和格式枚举在检查期确定；formats 中 time_zone 可引用已准备的非空 TimeZone，如 ctx.tz。字段必须存在于 data 的行 Schema。
