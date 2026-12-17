# 绑定计划与节点

`let` 在右侧表达式完成后绑定结果。管道算子产生新计划，下一步从新绑定继续。

```dari
let events = from(demo::Event::SOURCE);
let recent = events |> filter(events.occurred_at >= start_at);
```

同一管道内提前命名节点用 `syntax::as!`。
