# UnionSet 与联合查询

## 按输入选择入口

公共字段足以表达条件时，用 `from_union!` 读取模型发布的成员清单，再筛选公共字段。`UnionSet(T)` 描述哪些数据集能对齐到公共类型 `T`。

```dari
let items = from_union!(demo::Item, demo::Item::ALL);
let selected = items |> filter(items.status == demo::Status::Active);
```

需要各自的专有字段时，先建立分支，再用 `union_all!` 合并查询结果。下面假设两种来源分别发布了非空布尔字段。

```dari
let a = from(demo::Book::SOURCE).as!(book) |> filter(book.in_print == True);
let b = from(demo::Film::SOURCE).as!(film) |> filter(film.released == True);
let items = union_all!(demo::Item, [a, b]);
```

## 成员和能力

用 `from_union!(类型, [Dataset, ...])` 按公共行类型查询选定成员。第二个参数也接受模型发布的 `UnionSet(类型)` 命名清单，`类型::ALL` 选择全部成员，其他清单按各自定义限定范围。成员须为模型为该类型发布的 Dataset。用 `dari_kg_info` 点读类型或 `类型::ALL` 查看成员、公共属性和关系覆盖范围。点读 `类型::字段` 可查各成员的来源字段、常量或缺失情况。点读 `枚举::成员` 可查分类映射及归一化信息。

`from_union!(Type + TraitA + ?TraitB, [A, B])` 从候选数据集中选择实现全部必选能力的成员。命名清单与展开后的列表等价。若没有成员满足要求，检查失败。`union_all!(Type + TraitA, [a, b])` 逐分支检查，任何分支缺少必选能力都会报错。

两个入口都可用 `+ ?TraitB` 保留缺少该能力的成员。用 `dari_kg_info` 查看能力及实现成员。若该能力提供集合 `parts`，首次投影可写 `count(d.parts)`。必选能力返回 `Int`，可选能力返回 `Option(Int)`。缺少能力时结果为空，具备能力且集合为空时返回 0。各集合独立计数，保留输入行粒度。

## 分支对齐与关系

分支优先按起点数据集对齐。起点不属于该类型时，可对齐 `connect(deny_none(...))` 引入的当前节点。已按同一公共行类型对齐的分支可在筛选、排名后用 `union_all!(类型, [a, b])` 再次合并。合并保留重复行。需要选择公共列时，在合并后使用 `project`。

合并后可按公共列分组、聚合或排序，最后用 `top(N)` 或 `truncate(N)` 控制输出行数。`truncate(N)` 的总数覆盖截取前的结果。

集合的公共属性与 `connect` 引入的对端字段可直接作为 `group_by` 的键。模型为成员发布的常量分类可用 `==`、`!=` 或 `in [...]` 筛选。等值或不等值比较也可传入同类型的变量，分类列无需出现在最终投影中。若集合发布了关联筛选关系，使用 `filter(exists(Relation, 集合节点, 对端节点, 对端谓词))` 保留匹配的集合行。对端谓词可嵌套 `exists`，内层关系按内层端点解析。反向从对端出发时仍按声明顺序传节点，谓词改用集合属性。按匹配展开明细用 `connect(deny_none(Relation)).as!(peer)`。`exists` 在任一成员命中时保留当前行，`!exists(...)` 要求所有成员都未命中。查询范围包含关系尚未建模的成员时，检查会列出这些成员。题意允许限定范围时，可在 `from_union!` 的第二个参数中列出所需成员。

公共关系的对端至多匹配一行时，可用 `connect(allow_none(Relation)).as!(peer)` 保留集合行，再在 `project` 中选择对端字段。模型明确声明无此关系的成员与未匹配的行都返回空的对端值。用 `deny_none(Relation)` 只保留匹配行。

对端发布了完整身份键时，`group_by(peer)` 按对端身份跨成员归并。从分组结果 `g` 投影 `project({name: g.name})` 可保留同名不同身份的行，加入 `n: count()` 可统计每个身份关联的集合行数。

## 去重

合并后的明细需要整行去重时，用 `merged |> distinct() |> order_by(...) |> top(N)`。只统计某列的不同值时，可用下面的末尾算子。

远端查询可以在投影后用 `count_distinct(output.member)` 对完整结果中的非空成员去重计数。它是末尾算子，返回一行 `{count: Int}`，没有匹配时返回 0。例如按端口身份分组、用最新温度度量筛选后，投影宿主设备身份，再写 `output |> count_distinct(output.device_id)`。
