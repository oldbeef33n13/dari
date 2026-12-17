# 图表与表格的 `spec`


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

组件标签决定图表种类，`spec` 只声明映射和配置。常用字段有 `title`、`x_label`、`value_label`、`unit`、`style: {labels: True, colors: ["#..."], sort: "none"}` 和 `layout: {label_font: 12, title_font: 16, slant_ticks: False, tick_count: 8}`，具体字段由组件校验。

四种柱条图可设 `orientation` 为 `Orientation::Horizontal` 或 `Orientation::Vertical`，默认垂直。柱条图的行高由字体驱动。`value_min` 设置轴基线，标注仍使用原始数值。适用的图表支持 `second: {value: $.other, label: "...", unit: "...", kind: "line"}` 和 `marks: [{value: 80.0, label: "阈值"}]`。

类别标签逐项显示，长名称和图例按完整文本换行，渲染层按换行数预留空间。单序列图和宽表多序列保留输入行，允许标签重复。显式长表序列、Heatmap 和 RadarChart 要求坐标唯一。Sankey 和 NetworkGraph 逐行保留平行边，NetworkGraph 要求节点 id 唯一。Histogram 分桶、BoxPlot 计算分布统计，堆叠图按声明加总。

图表和 Table 接受空结果并显示“无数据”，Table 保留表头。`spec` 的结构和字段选择在检查期确定，所选字段须存在于输入行。Table 的 `columns: [$.label, $.n]` 决定列顺序，也接受 `["label", "n"]`。裸标识 `[label, n]` 表示静态绑定引用。`labels: {label: "类别", n: "数值"}` 覆盖表头。显示格式见 `syntax::formats`。

## 类别与系列标签

枚举默认显示模型发布的名称。`spec.value_labels` 可覆盖表格单元格、分类轴、饼图扇区和系列图例的标签，如 `value_labels: {cls: $.cls.lookup!(class_labels) |> unwrap_or("其他")}`。查找键与输入字段的业务类型一致且唯一。标签使用静态文本，未命中时默认显示原值。分类和系列按原值对齐，同名标签可以同时显示。查找见 `ops::lookup!`。
