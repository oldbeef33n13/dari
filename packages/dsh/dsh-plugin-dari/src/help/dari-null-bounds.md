# 空值和上界

## 结果上界

每个顶层 `data x = query_remote! { ... };` 及实际执行的远端阶段，在 check 时必须证明结果至多 500 行，包括未使用的远端节点。LineChart 输入至多 500 行，其余表格或图表输入至多 110 行，超界先聚合或按业务排序后用 top 或 truncate，不自动截断，也不按整份报告累计。展现还须满足组件类型及空数据规则。聚合针对完整输入，不先截取样本。is_empty(table) 对已取得的有界结果检查是否有结果。truncate(n) 的 n 为静态整数 1..500，多行取前 N 必须 order_by；已知有界输入的后处理无需重复限行。空键分组的整体聚合至多一行，可直接 into_opt()，返回 Option(Schema)。可选行可在展示树中解构，见 dari-work 的技术总览。

## 空值与非空投影

`&&` 和 `||` 接受 `Bool` 和 `Option(Bool)`。两个操作数均为 `Bool` 时结果为 `Bool`，任一操作数可空时结果为 `Option(Bool)`。按 SQL 三值逻辑，`False && unknown` 为 `False`，`True || unknown` 为 `True`。`filter` 和 `if` 要求 `Bool`，可用 `unwrap_or` 显式处理未知结果。

`filter` 的条件为 `Option(Bool)` 时，`filter(deny_none(expr))` 排除未知结果，`filter(allow_none(expr))` 保留未知结果。两者分别等价于在条件上使用 `|> unwrap_or(False)` 和 `|> unwrap_or(True)`。策略只处理整个条件的结果，不收窄参与计算的字段。

`group_by({id: deny_none(a.id)})` 在分组前排除空键。`project({id: deny_none(g.id)})` 在投影后、排序和限行前排除空值行。两者将对应的 `Option(T)` 收窄为 `T`。改用 `allow_none` 保留空组或空值，类型不变。空字符串不等于空值。

`$.x.y` 按输入行类型逐级选择记录字段；`$.x?.y` 在 x 为 None 时整个选择器返回 None，否则继续取字段。`?` 要求 Option，返回类型为 Option(最终字段类型)，不叠加 Option。普通 `.` 不隐式穿透 Option。`$` 只在组件字段配置或 map_opt 的行上下文中使用。UseValue(ref = prepared.value) 使用具名数据引用。

`value |> unwrap_or(default)` 在值为空时求非空默认值，结果类型为 `T`。

`left |> or(right)` 在左侧为空时取另一个同类型的可空值，结果类型为 `Option(T)`。远端明细投影可以用 `project({name: a.name |> or(b.name)})` 合并两个可空名称。两列都为空时保留该行，名称留空。
