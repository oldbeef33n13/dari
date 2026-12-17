# 可空条件怎样组合，在哪一步处理未知值？

`&&` 和 `||` 使用三值逻辑。任一操作数可空时结果为 `Option(Bool)`。未知与假做 `&&` 得假，未知与真做 `||` 得真。先计算完整条件，再决定如何处理未知。

```dari
let hits = events |> filter(deny_none(events.a == 3 || events.b == 4));
```

`filter(deny_none(expr))` 等价于 `filter(expr |> unwrap_or(False))`，`allow_none` 对应 `True`。策略作用于条件结果。`if` 需要 `Bool`，可用 `unwrap_or` 明确默认值。

`deny_none` 收窄处理过的键或投影列。对端自身的可空属性仍需按字段处理。`is_some(x)` 和 `is_none(x)` 只返回布尔值，原字段保留其类型。空字符串是有值的文本。

两列都可空时用 `ops::or` 保留可空性，需要非空默认值时用 `ops::unwrap_or`。
