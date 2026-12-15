# 沿关系查询与关联筛选

query_remote! 通过 from 引入模型源，用 `from(公开Dataset符号).as!(a) |> connect(公开Relation符号).as!(b)` 遍历关联。as! 绑定当前节点并保留整个计划，connect 从当前节点推导对端 Dataset，连续连接从最新节点继续。Relation 决定连接方向、基数和可选关联。显式保留未匹配行时，对端维度可空。自关联使用 `connect(Relation, from_node, to_node)`：先分别 `let parent = from(Dataset); let child = from(Dataset);`，端点顺序对应 Relation 发布的 `from` 和 `to`，管道输入可以是任一端。先用 dari_kg_info 读取涉及 Dataset 的 Relation 符号及端点。维度筛选作用于聚合前原始行，独立的度量 filter 作用于聚合后；支持多个度量 filter。维度比较采用 `成员 比较符 参数`，可连续 filter 或嵌套 `&&` 或 `||`；文本筛选使用 `contains`、`not_contains`、`starts_with` 或 `ends_with`，参数为成员和 String 值，不区分 ASCII 大小写。参数用声明的逻辑类型，例如 EpochMillis(...)、模型 newtype 或 Type::Variant。模型检查字段是否允许对应算子。排序可引用未投影成员；聚合后只能按已有分组键、已按身份分组的节点维度或聚合度量排序，模型拒绝会改变分组口径的隐藏排序。

远端筛选支持 `列 in [值, ...]`、`列 not_in [值, ...]` 和 `!(条件)`。列表值使用与列相同的业务类型。可空比较取反后仍可能为空，按业务口径用 `unwrap_or(False)` 或 `unwrap_or(True)` 指定空值行为。

`connect(deny_none(Relation)).as!(peer)` 只保留成功关联到对端的行。对端身份键在后续查询中为非空类型，可以用 `group_by(peer)` 分组。对端字段自身声明的可空性保留。 `connect(allow_none(Relation)).as!(peer)` 保留未匹配的输入行，对端身份键为 `Option(Id)`。只有当前方向和上游节点能保证匹配时，才可直接使用 `connect(Relation)`。

一对多关联可投影对端明细，每个匹配产生一行，原节点的唯一性和行数上界不能直接沿用。关联只用于筛选时，用 `filter(exists(Relation, from_node, to_node, peer_predicate))`。 端点按已发布关系的 `from` 和 `to` 顺序传入，谓词使用对端维度。可以从根节点或已通过 `connect` 引入的节点筛选，结果保留当前计划的行粒度。对端有多条匹配时，根节点的每行仍只计一次。遇到联接可能放大度量的诊断时，可以用此写法先筛选再聚合。

`filter(!exists(Relation, from_node, to_node, peer_predicate))` 保留没有匹配对端行的输入行。对端谓词和端点作用域与 `exists` 一致。

投影保留一个能确定关系方向的完整非空端点身份后，可继续 `let linked = rows |> connect(deny_none(Relation)).as!(peer);`。改名、排序和取榜首保留来源。`linked` 优先读取原投影列，也能读取唯一匹配的对端成员。重名时用 `peer` 指定对端。用 `allow_none` 保留无子项的主体，`count(peer.id)` 统计对端 ID 非空的行数，`count_distinct(peer.id)` 统计不同 ID 数。

## 按身份匹配数据集

先前用 `data selected = query_remote! { ... };` 定义的普通远端表可直接在后续 `query_remote!` 内作为管道输入或关联对象。只供远端组合时，计划保留完整结果与身份。显式的排序和限行仍然生效。交给表格或取值时另行检查返回上界。

模型节点可直接与榜单或投影结果匹配。复合身份须保留全部键。左侧可用模型发布的所属对象引用，`connect(deny_none(right))` 排除空键和未匹配行，`connect(allow_none(right))` 保留左行。取右列须证明右键唯一。`exists` 允许右侧重复。任一键分量为空均无匹配，`!exists` 保留未匹配行。键列可以改名。模型根据来源识别身份。两侧有多个共同身份时，在投影中选定一个。

- `left |> filter(exists(right))` 保留有匹配的左行，`filter(!exists(right))` 保留无匹配的左行。多个结果集可写 `filter(exists(a) || exists(b))`，也可与行条件组合。右侧多次命中仍只保留一次左行。
- `left |> connect(deny_none(right))` 取得匹配行的右列。`connect(allow_none(right))` 保留全部左行，未匹配时右列为空。右侧身份须可证明唯一，例如按完整身份分组再投影。同名身份键保留左列，其他重名列须改名。可用原绑定区分两侧成员。含模型节点时，用 `project` 明确交付列。
- 两侧分别保留具体关系的两个端点身份时，用 `filter(exists(Relation, right))` 或 `connect(deny_none(Relation), right)`。保留未匹配行用 `connect(allow_none(Relation), right)`。沿一对多方向取列会展开行。

## 模型关系的端点和谓词

虚拟子集继承父 Dataset 的成员、分组维度和关系。用子集公开符号作为源时，模型自动应用子集的行条件。通过父关系指向某个子集时，先用 `from(子集)` 声明目标，并按关系发布的顺序显式传入两个端点。目标子集可能缩小匹配范围，可用 `allow_none` 保留未匹配行，或用 `deny_none` 排除。

原始节点上的 `exists` 返回 `Bool`，可与行条件组合，例如 `filter(a.active == True || exists(...))`。若整体为 `Option(Bool)`，须显式处理空值。每个对端只在自己的谓词内可见。可空对端谓词用 `deny_none(条件)` 将空视为不匹配，或用 `allow_none(条件)` 将空视为匹配。没有对端时，`exists` 仍为假。

对端谓词可嵌套 `exists`。例如 `exists(R, a, b, deny_none(b.active == True) && exists(S, b, c, c.name == "A"))` 要求同一条 b 同时满足自身条件与关联条件。内层必须关联外层对端。

直接关系的 `exists(Relation, from_node, to_node, peer_predicate, 2)` 要求对端至少有两条满足谓词的记录。第五个参数为正整数字面量，日期和状态等条件写在对端谓词中。

```dari
data matched = query_remote! {
    let item = from(demo::Item::SOURCE);
    let group = from(demo::Group::SOURCE);
    item |> filter(exists(demo::ITEM_OF_GROUP, item, group, group.name == "A"))
         |> group_by({}) |> project({total: count()})
};
```

```dari
data rows = query_remote! {
    let linked = from(demo::Item::SOURCE).as!(a)
        |> connect(deny_none(demo::ITEM_OF_GROUP)).as!(b);
    let output = linked |> project({item:a.name,group:b.name});
    output |> order_by(asc(output.item)) |> top(10)
};
```

按最新采样筛选明细时，分别从采样和明细数据集出发，两边都投影宿主的同一种身份。采样分支用 `top_per` 按宿主选最新行，再筛选阈值，把完整的命中集合交给明细分支的 `filter(exists(selected))`。若还要展示采样值，用 `connect(deny_none(selected))` 关联每个宿主至多一行的命中集合。在最终明细上排序和限行。若最新采样为空且应排除该实体，在阈值比较上用 `unwrap_or(False)`。

统计每个实体的关联记录数并保留零值时，从关联记录出发按实体身份分组计数，再把这份计数结果左连回实体台账。在后续 `project` 保留实体身份，对右侧可空计数使用 `joined.n |> unwrap_or(0)`。
