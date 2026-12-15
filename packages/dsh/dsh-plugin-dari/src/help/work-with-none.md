# 处理 Option(T) 的空值

## 决定保留哪些行

| 位置 | `allow_none` | `deny_none` |
| --- | --- | --- |
| `filter` 的可空条件 | 保留真和未知 | 只保留真 |
| `connect` 的可空关系 | 保留未匹配行，对端可空 | 只保留匹配行 |
| `group_by` 的可空键 | 保留空组 | 分组前排除空键 |
| `project` 的可空列 | 保留空值和可空类型 | 排除空值行，输出 `T` |

```dari
let linked = events |> connect(allow_none(demo::EVENT_OWNER)).as!(owner);
let groups = linked |> group_by({region: allow_none(owner.region)});
let rows = groups |> project({region: groups.region, n: count()});
```

`deny_none` 收窄处理过的键或投影列。对端自身的可空属性仍需按字段处理。`is_some(x)` 和 `is_none(x)` 只返回布尔值，原字段保留其类型。空字符串是有值的文本。

## 决定用什么值补空

- `a |> or(b)` 接受两个 `Option(T)`，返回首个非空值。两者都为空时结果为 `None`，类型为 `Option(T)`。
- `a |> unwrap_or(default)` 以 `T` 作默认值，结果为 `T`。默认值只在左侧为空时求值。

```dari
let rows = events |> project({name: events.alias |> or(events.name)});
```

## 组合可空条件

`&&` 和 `||` 使用三值逻辑。任一操作数可空时结果为 `Option(Bool)`。未知与假做 `&&` 得假，未知与真做 `||` 得真。先计算完整条件，再决定如何处理未知。

```dari
let hits = events |> filter(deny_none(events.a == 3 || events.b == 4));
```

`filter(deny_none(expr))` 等价于 `filter(expr |> unwrap_or(False))`，`allow_none` 对应 `True`。策略作用于条件结果。`if` 需要 `Bool`，可用 `unwrap_or` 明确默认值。

## 取可选行的字段

在组件或 `map_opt` 的行选择器里，`$.x.y` 逐级取字段，`$.x?.y` 在 `x` 为空时返回 `None`。`?` 要求可空输入，结果只保留一层 `Option`。正文用 `UseValue(ref = prepared.value)` 引用具名数据。
