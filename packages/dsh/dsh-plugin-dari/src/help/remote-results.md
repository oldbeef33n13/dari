# 远端投影、筛选与排名

使用 `from(Dataset)` 引入模型发布的数据集，用 `project` 选择结果列。

远端 project 接受已发布成员及模型支持的分桶、时间转换、deny_none。已投影的非空同类型数值列可在结果投影中按类型能力做 `+`、`-`、`*`。可空列先按业务含义处理，例如 `(r.n |> unwrap_or(0)) + r.m`。枚举默认使用模型展示名，`spec.value_labels` 可覆盖。

远端筛选可写 `filter(row.status in [ModelStatus::Fault, ModelStatus::Offline])`。候选列表不能为空，值必须与维度的业务类型相同，维度须支持等值筛选。可空维度沿用等值比较的空值规则，例如用 `(row.status in [...]) |> unwrap_or(False)` 表达空值不匹配。

维度筛选作用于聚合前原始行，独立的度量 filter 作用于聚合后；支持多个度量 filter。维度比较采用 `成员 比较符 参数`，可连续 filter 或嵌套 `&&` 或 `||`；文本筛选使用 `contains`、`not_contains`、`starts_with` 或 `ends_with`，参数为成员和 String 值，不区分 ASCII 大小写。参数用声明的逻辑类型，例如 EpochMillis(...)、模型 newtype 或 Type::Variant。模型检查字段是否允许对应算子。排序可引用未投影成员；聚合后只能按已有分组键、已按身份分组的节点维度或聚合度量排序，模型拒绝会改变分组口径的隐藏排序。

用 `rows |> order_by(desc(rows.score), asc(rows.id)) |> nth(2) |> into_opt()` 取得第二行。位置从 1 开始，按排序后的行逐行计数。并列时用稳定次键。行数不足时，`nth` 返回空表，`into_opt()` 将它转换为 `None`。

有序结果用 `top(N)` 回答排名问题，返回完整的入榜结果。清单需要同时说明完整规模时，使用末尾的 `truncate(N)`，总数按同一口径在截取前计算。远端模型须证明能提供精确总数。表格自动显示总数和实际展示条数。正文需要引用计数时可用 结果绑定名加计数列，如 `rows.total_count` 或 `rows.fetched_count`，两者均为 `Int`。空结果的两个计数均为 0。`top(N)` 和 `truncate(N)` 后可接一次 `project` 选列或改名。省略排序列仍保留原顺序和清单总数。`top` 的结果可继续筛选、计算新列、重新分组、排序或关联，操作只作用于入选行。

模型节点按发布的主体键或身份键分区，投影后分区依据须有一个完整非空身份。关联结果含多个身份时，可用 `linked |> top_per(parents, desc(child.ts), 1)` 指定关联前的父表绑定。`let latest = rows |> top_per(rows, desc(rows.ts), 1);`，原节点仍可用于 `filter` 和 `project`。有完整行键时可继续 `connect`，先选行再关联。先排名再筛非空得到最新记录中的非空值，先筛非空再排名得到最新有效记录。`truncate_per` 可直接接在节点后再投影，保留两列计数，不可再筛选或展开关联。

远端明细、分组投影和已对齐的合并结果都可以接 `top_per`。取最新采样时，先按时间排名，再判断入选行的值。最新行缺测时保留缺测语义。只有取最新有效采样时才在排名前排除缺测。投影分区键、时间、并列排序键和观测值后使用 `out |> top_per(out, desc(out.ts), asc(out.slot_id), 1) |> order_by(desc(out.temperature), asc(out.device_id)) |> top(50)`。分区排名作用于全部满足条件的采样，末尾的 `top(50)` 限定返回的设备数。`top_per` 后的 `filter` 作用于入选行。投影后可直接分组、去重或用 `count_distinct` 计数。返回明细时再按结果排序并限行。

远端 `truncate_per` 使用与 `top_per` 相同的参数。每行带有该组的 `partition_total_count` 和 `partition_fetched_count`。需要证明分区数量有界，末尾的全局排序和限行须覆盖各组返回行数的上界。有限类型域可以提供此证明。分区键对应有界榜单的连接键时，`filter(exists(right))` 或 `connect(deny_none(right))` 也可以提供此证明。

query_remote! 的行级 filter 可用 `is_some(a.optional_dimension)` 筛选非空值，`is_none(a.optional_dimension)` 筛选空值。可用 `&&` 或 `||` 与其他维度条件组合。使用模型发布的可空、可筛选维度成员；空字符串仍属于非 NULL，不等同于无数据。可空性包括字段声明和可选 Relation 引入的缺失；`is_some` 和 `is_none` 仅筛行，不自动改变输出字段类型，需要非空列时投影使用 deny_none。这些条件在数据库内执行。可空标量参数可以保留身份下钻，例如 `filter((a.item_id == selected_id) |> unwrap_or(False))`：Some(id) 精确匹配，None 配 False 返回空集，配 True 接受未知条件；None 不会取消筛选。参数保留业务类型及内部 codec。聚合度量阈值仍要求非空参数。

远端查询中的参数表达式若不引用模型节点，会在本地计算并携带类型传入模型，例如 `a.ts >= to_datetime_utc(days[0].start.epoch_millis)`。引用模型列的时间转换由模型检查与执行。

远端投影前，字段引用属于由 `from` 或 `connect` 绑定的具体节点，分组后通过结果绑定读取身份属性；投影后，通过结果绑定引用新的列。project 改变行 Schema，distinct 保留该 Schema；写 `let output = rows |> project({...}) |> distinct(); output |> order_by(asc(output.field))`，不要继续用投影前名称引用新列。

同行、关联后和分组投影可用 `difference(a,b)`、`ratio(a,b)`、`growth_rate(a,b)`。输入须为兼容数值，业务类型须允许相应运算。空值传播。差值保留业务类型，比率和增长率返回 `Option(Ratio)`，按百分比展示。比率分母为零、增长率基线非正时结果为空。

## 每组一行展示多个名次

先投影分区键、排序列和要展示的列。`let w = rows |> wide_per({id: rows.id}, desc(rows.value), asc(rows.ts), 3);` 每组返回一行。分区列保留原名，其他列按名次展开为 `value_1`、`ts_1` 至 `value_3`、`ts_3`。同一名次取自同一行，缺位留空。输出至多 500 列。结果可继续排序和限行。
