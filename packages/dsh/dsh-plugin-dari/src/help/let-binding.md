# 用 let 绑定结果，用 as! 命名节点

## 分两步写

`let` 在右侧表达式完成后绑定结果。下一条语句可以用这个名字取字段。

```dari
let e = from(demo::Event::SOURCE);
let recent = e |> filter(e.occurred_at >= start_at);
```

## 在同一条管道取字段

在需要引用的节点上写 `.as!(名字)`。下面的 `e` 从 `from` 之后可用，`recent` 在分号后可用。

```dari
let recent = from(demo::Event::SOURCE).as!(e)
    |> filter(e.occurred_at >= start_at);
let rows = recent |> project({id: e.id, time: e.occurred_at});
```

若 `let e = from(...) |> filter(e...)` 提示 `Unknown binding e`，可采用以上任一写法。`let e = from(...).as!(e)` 会在声明完成后遮蔽节点名，给管道结果取独立的名字可以避免歧义。

## 关联和投影

`connect(...).as!(owner)` 命名对端。用各自的节点名区分同名字段。投影后按结果的列名引用。

```dari
let linked = from(demo::Event::SOURCE).as!(e)
    |> connect(deny_none(demo::EVENT_OWNER)).as!(owner);
let rows = linked |> project({event_id: e.id, owner_id: owner.id});
rows |> order_by(asc(rows.event_id)) |> top(10)
```
