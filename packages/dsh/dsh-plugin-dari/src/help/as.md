# 管道中的节点别名

`.as!(e)` 让当前节点从该位置起可引用，同时保留当前计划。关联后用各节点名区分同名成员，投影后按结果列名引用。

```dari
let recent = from(demo::Event::SOURCE).as!(e)
    |> filter(e.occurred_at >= start_at);
let rows = recent |> project({id: e.id, time: e.occurred_at});
rows |> order_by(asc(rows.time)) |> top(10)
```

`let e = from(...).as!(e)` 在声明完成后会遮蔽节点名。给节点和计划各取一个名称可保留两种引用。给已有节点新增别名会保留其身份及关系端点。
