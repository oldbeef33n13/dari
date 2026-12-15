# Dataset、Subset 与 from

`T` 是行类型。点读 `T` 查看字段与关系，点读 `T::字段` 核对类型和运算能力。查询入口用模型发布的完整符号。

## 读取全集或子集

```dari
let events = from(demo::Event::SOURCE);
let alerts = from(demo::Event::ALERT);
```

`Dataset(T)` 以 `T::SOURCE` 读取全集。`Subset(T)` 由模型限定行范围，默认继承父集成员。例如 `ALERT` 已经限定事件类别，可以继续按时间筛选。点读子集符号核对范围和可用关系。

## 选择字段和维度

```dari
let recent = alerts |> filter(alerts.occurred_at >= start_at);
let groups = recent |> group_by({category: alerts.category});
let rows = groups |> project({category: groups.category, n: count()});
```

`attribute` 描述属性，`measure` 表示观测量或度量。聚合能力由类型和查询上下文决定。`dimension 名称 [键列]` 声明完整的分组键。同一属性可以参与多个维度。单列维度可以单独分组，复合维度需要完整键。仅参与复合维度的字段要和其余键一起使用。分组见 `help::REMOTE_GROUPING`，可空键见 `help::WORK_WITH_NONE`。

同一管道里引用刚引入的节点见 `help::LET_BINDING`。多个来源共享公共类型时，用 `from_union!(T, T::ALL)` 读取 `UnionSet(T)`，见 `help::UNIONSET`。
