# 按身份分组与查回实体

`group_by` 的输入计划放在 `|>` 左侧，参数是该计划中由 `from` 或 `connect` 绑定的身份节点；身份依据模型发布的绑定，名称字段不代替身份。分组结果必须继续用于投影：

```dari
data ranked = query_remote! {
    let rows = from(demo::Item::SOURCE).as!(a);
    let filtered = rows |> filter(a.category == demo::Category::A);
    let grouped = filtered |> group_by(a);
    let output = grouped |> project({label:grouped.name,value:count()});
    output |> order_by(desc(output.value)) |> top(5)
};
```

当模型发布了完整的可投影身份键时，可在紧接的 `project` 使用 `count()`、`avg(列)` 或 `max(列)`。聚合基于分组前的输入行。`let g = rows |> group_by(a)` 后，`g.name` 和 `g.a.name` 都读取该身份的名称，`avg(g.value)`、`avg(g.a.value)` 与 `avg(a.value)` 等价。命名身份 `group_by({owner:a})` 对应 `avg(g.owner.value)`。单列身份可直接投影 `g.owner`，复合身份分别投影各键列。沿关系筛选而无需读取对端数据时，可用 `exists` 保留输入粒度。

同名不同身份分别成组。可将身份与普通维度或另一个身份放在同一键对象中。结果的唯一键由各身份的完整键和独立维度组成。只能通过身份读取模型确认由它决定的属性。若身份决定已连接关系的键和条件，且对端至多一行，可直接投影对端的身份属性。可选关联未匹配时保留空值。

```dari
let g = linked |> group_by({owner: t, kind: d.kind});
let rows = g |> project({id: g.owner.id, name: g.owner.name, kind: g.kind, n: count()});
```

关联可能缺失时，写 `group_by({owner: allow_none(t), kind: d.kind})` 在每类保留一个空身份组，或写 `deny_none(t)` 排除缺失身份。身份非空时，其名称等属性仍按各自的可空性处理。

示例中的 demo:: 符号仅说明语法，实际使用模型发布的精确符号。let 绑定不可变：从 filtered 分组得到 grouped 后，从 grouped 继续；不单独调用 group_by(a)，也不从旧计划重新投影。

已从关联目标节点取得类型化身份时，直接投影并复用该身份作为后续筛选参数，无需另查源节点的引用字段。例如 `data selected_id = map_opt(top, $.item_id);`，随后在已关联的 item 节点上使用 `filter((item.id == selected_id) |> unwrap_or(False))`。源引用与目标身份由 Relation 连接，不自动获得相同的分组权限；可选关联未匹配时，多个不同源引用可能对应同一个空目标。分类、身份和记录粒度依据模型契约区分。

结果已经投影出身份和来源域时，可用 `rows |> lookup_identity(rows.id, rows.domain, "label")` 补展示名称。明细或分组结果中同一身份可出现多次。两列须追溯到同一绑定发布的解析身份或公共实体键。公共实体的每个分类须有唯一的台账名称映射。由多个候选目标唯一匹配得到的身份也可补名，模型须为各目标声明名称列。补名保留输入行数和已有排序，查不到时名称为空。若名称参与排序，先补名再排序和限行。名称仅用于展示时，可以先排名再补名。远端最终结果仍须证明有界。
