# 展示树与交付

树节点写 `Component(attr = value) [children]`。tree! 只组织文本、组件引用和条件；计算、映射和格式准备放在前序 `data`或 `do`。

固定文案直接写字符串，查询结果用 `UseValue` 引用，例如 `p ["最近 7 天共 ", UseValue(ref = total), " 条"]`。

UseValue(ref = a.b.c) 只接受直接标量引用，字面量、调用、算术和空值默认值处理提前放在 data 中。先用 data highest_value = map_opt(highest,$.value); 准备可选标量，再用 UseValue(ref = highest_value) 展示。记录字段可先在 `data` 或 `do` 中绑定。条件写 `if condition [...] else [...]`；可选行写 `if let Some(row) = highest [...] else [...]`，行存在不代表其中字段非空，可继续解构。各分支均检查类型，执行时只渲染选中分支。

图表及 Table 直接内联在 Answer 或 Report 中，例如 `BarChart(data = rows,spec = {...})`。spec 不含 kind，组件标签决定种类。完整组件和配置见 `help::FIGURES_COMPONENTS`。

同一份 Answer 可按分析顺序穿插多张图、表和说明文字。需要在对话里交互时将组件直接写在 Answer 中，每张图用独立的业务标题。DSH Web 对前 16 张图和前 16 张表分别加载交互组件。改期和下钻按图单独判断，其他图表保持原始结果。

## 提交前核对交互

用 `dari_check` 检查当前稿。核对每个视图的动作、目标表和范围。类型检查通过时仍可能缺少交互。可以保留用户口径补齐的，在同一稿件修正并重新检查。

- 单表的翻页、排序、筛选和搜索是基础能力。保留原始名称和身份键后，查看对象档案可自动推导。正文中的单个名称没有表格的档案入口。
- 分组图和同范围明细可自动联动。指定只筛某张表、优先目标、逐层下钻或只关闭某个视图的动作时，用 `interaction!` 限定。核对预检是否列出该目标或已关闭的动作。
- 同范围的网络设备 CPU、内存日均值分两张图展示时，默认复用同一份五列查询，核对预检中的「两图同步日期和独立采样」。范围不同或明确要求分别改期时保留独立查询。
- 查询的关联、筛选和分组决定能否还原原始记录。声明不能弥补缺失的身份或不一致的范围。不能删减业务条件换取交互，无法满足时保留真实口径并说明限制。

## 分类图联动明细

分类联动只支持原始分组维度。日期分桶、峰值、每日排名不属于该能力。峰值溯源应同时交付可信的峰值趋势和按日核对的原始采样证据，保留日期、设备、采样时间和数值，明确并列或截断边界。不要为此写 filter 或把均值拆解当作峰值来源。

用户希望点选柱形、条形或饼图筛选下方明细时，将 `BarChart` 或 `PieChart` 和 `Table` 放在同一份 Answer 中。两份远端查询使用同一数据集、相同筛选条件与参数。分类查询按一个原始维度 `group_by`，直接投影分组键，中文名称用展示知识或 `value_labels`。明细查询投影原字段，按稳定顺序排列，用 `truncate(110)` 保留总数。图表和明细会自动关联，无需为分类图写 `interaction!`。

例如告警分布按 `ic::CurrentAlarm::SOURCE` 的 `alarm_severity` 统计数量，明细按告警发生时间倒序。选择「重要」后，明细只显示原查询范围内的重要告警。不同口径、跨表推断、仅取 Top N 的明细不自动联动。用户明确指定的筛选、连接和数量限制优先。

饼图按级别、柱形图按资源类型时，两张图可以同时筛选同一张明细表。同一维度重新选择会替换旧值。若用户限定联动表格，可用 `PieChart(view="by_level",data=categories,...)`、`Table(view="details",data=page,...)` 和 `interaction! { on categories.level in by_level { filter(target: details.severity); } }`。两个字段须直接来源于同一个分组维度。

同一分类图有多张符合条件的明细表时，新版 Web 客户端让用户选择目标表，并在当前回答实例中记住选择。用户要求「只筛第一张表，另一张保留作对照」时，给两个表不同的 `view`，在需要限定的每张图上分别声明 `filter(target: ...)`。不要为普通表头排序、搜索或分页生成事件代码。

## 从站点告警数查看历史事件

用户问「最近七天哪个站点告警最多」时，IC 可从 `ic::CurrentAlarm::SOURCE` 通过 `connect(deny_none(ic::ALARM_SITE_REFERENCE)).as!(s)` 关联站点。需要站点所属租户时再通过 `ic::SITE_BELONGS_TO_TENANT` 关联。先应用时间和业务条件，按 `group_by({site: deny_none(s)})` 分组，只投影站点 ID、站点名称和 `count()`，再排序并取前几名。只按站点名分组会合并同名站点。

普通柱图用站点名称作类别、计数作数值。排名表显示站点名称和计数。交付时会自动检查能否从柱子和计数查看原范围内的告警，无需写 `interaction!` 或额外生成明细表。点击站点名称进入站点档案，里面的当前告警列表有自己的范围。以交付回执为准，不承诺任意聚合都能下钻。

仅要求站点所属租户时，可以直接从站点关联租户并过滤。若用户指定了多种归属条件，例如允许告警所属或站点所属任一满足，必须保留完整条件。预检无法验证这种历史明细时，不承诺可以点击还原全部历史事件。

若用户指定只关闭某个视图的告警明细，给该组件加 `view="ranking"`，在 `answer` 前写 `interaction! { on rank_rows.n in ranking { drill_down(by: ic::CurrentAlarm::SOURCE, mode: off); } }`。这里 `rank_rows` 是该组件的远端表，`n` 是计数列。显式要求按原事件下钻时可省略 `mode: off`。站点档案用名称列的 `open_profile` 单独控制。

## 让 CPU 和内存趋势同步改期

当用户要对照同一范围的网络设备 CPU 和内存使用率，且按有效样本求均值符合要求时，复用一个 `ic::NetworkDeviceKpi::SOURCE` 查询。按当地完整自然日分组，只投影日键、`avg(k.device_cpu_sample)`、`count(k.device_cpu_sample)`、`avg(k.device_memory_sample)` 和 `count(k.device_memory_sample)`。日键升序排列，行数上限覆盖整个日期范围。用同一张远端表画两张单系列 `LineChart`，各取一个均值列，标题只写指标名称。

DSH 会检查两图是否可以同步日期、分别选择日均值或小时均值。初次交付为日均，用户勾选「同步日期」后再一起改期。这一能力无需生成 `interaction!`、`ui_state!` 或 `sample_by`。不同范围、其他统计口径或明确要求首答为小时值时，应保留原需求，不得擅自改成日均。

## 可选的折线图下钻

DSH Web 可从普通稿件推导下钻目标。在 IC 的 SQLite 工作区，设备 KPI 的 CPU 或内存按日均值可按设备回查。主查询已从设备关联到站点、按设备分类分组时，可选按设备或按站点回查。保留原始日键、分组标识和相同采样列的非空计数。

网络、存储、服务器和 PON 的受支持日均趋势也可回查。用户需要完整自然日时，对分桶时间列按 `>= start` 和 `< end` 过滤，边界分别为首日和截止日次日的当地零点。用 `calendar_bucket` 保留原始日键，图上再格式化为日期。设备等权口径需先求每台设备的日均值，再按日求设备均值。为所有分类提供可区分的系列名称，避免多个类别都映射为“其他”。不要为了交互修改用户指定的时间窗口。

用户要看全部明细时，单数据集或 `from_union!(ic::DeviceBase, ic::DeviceBase::ALL)` 设备清单按业务字段明确排序后使用 `truncate(110)`，保留总条数。DSH 可在支持稳定排序的明细表上分页和搜索全部命中行。110 行是原文预览上限，不要写成用户只能查看前 110 行。用户明确只要前 N 条时仍使用 `top(N)`。需要在对话中筛选时把图和表直接放入 Answer，仅提供 Report 链接时正文不含这些交互组件。

用户指定目标时，可在 `answer` 前写 `interaction! { on daily.memory { drill_down(by: ic::Site::SOURCE); } }`。这里 `daily` 是 `LineChart` 引用的远端表，`memory` 是其 `value` 绑定的数值列，按设备查看时用 `ic::NetworkDevice::SOURCE`。目标必须已出现在原查询的关系链中。检查回执中的警告，不得为启用动作擅自增加关联、删除过滤或修改聚合。首答无需另写明细查询。

## 指定交互的作用范围

先用 `dari_check` 核对每个视图。站点优先且可独立切换全部设备用 `prefer`，只有设备范围随选中站点缩小时才用 `drill_path`。关闭某张图的下钻也必须写明已有的目标，例如 `on daily.memory in memory_trend { drill_down(by: ic::Site::SOURCE, mode: off); }`。不改变其他视图的动作。预检只检查结构，最终以实际交付回执为准，不能为消除警告删除用户要求的声明。

全量明细在排序前直接投影主表唯一标识，可在 columns 隐藏。补充设备名称时可保留主表，用模型证明至多匹配一行的可选关联。不要对明细二次聚合或中途截断。分类图用原始字段，指定联动范围时仅对需要筛选的目标表写 filter。

同一数据用于多张图时，给目标组件一个唯一的 `view="trend"`，用 `on daily.cpu in trend` 限定本图。默认仅使用指定目标。希望首选站点且保留其他可用分组时写 `drill_down(by: ic::Site::SOURCE, mode: prefer);`。用户要求先按站点再看网络设备时写 `drill_path(by: [ic::Site::SOURCE, ic::NetworkDevice::SOURCE]);`。同一指标、同一范围只写一条下钻规则。用 `mode: off` 关闭该范围的对应动作。不要为基础操作声明交互。

告警明细优先投影 `a.alarm_name`、`a.alarm_csn`。展示设备名称时优先使用台账名称或 `a.alarm_source_name`，可同时保留 `a.main_device_id`。管理对象 `a.managed_object_name` 可能是部件，应标注为告警对象。唯一标识可在 `columns` 隐藏。身份核实后，点击告警名称查看这条告警，点击设备名称查看设备档案。两项默认生效。按名称汇总时保留原分组口径。

在 Answer 的表格中直接投影站点、租户、设备、部件、端口或物理链路的名称，服务会为可核实身份的列自动提供详情和后续关联。物理链路保留 A、Z 端设备与端口各自的原始名称，或用同一条件的 case_when 表达本端和对端。不要拼接链接、从名称猜身份或改写用户要求的分组。仅按名称汇总时不要承诺能跳到单条记录。需要单独禁用某一列时，在对应字段上声明 open_profile(mode: off)。

设备清单中用原始设备名称列承载档案入口。若用户要求在档案中查看所属站点或当前告警摘要，使用下例，`devices.name` 对应实际投影，`inventory` 对应 `Table(view="inventory",data=devices,...)`。

```text
interaction! {
    on devices.name in inventory {
        open_profile();
        navigate(to: ic::Site::SOURCE, via: ic::DEVICE_BELONGS_TO_SITE);
        action(ic::current_alarms);
    }
}
```

所属租户可用 `navigate(to: ic::Tenant::SOURCE, via: ic::DEVICE_BELONGS_TO_TENANT);`。这些声明只给档案追加已登记的只读内容。当前告警摘要显示总数及最近三条名称。如果要求逐条筛选或浏览明细，请另交付明细表。需要关闭档案时用 `open_profile(mode: off);`。检查提交回执中的可用动作和警告，保留查询原有口径。

## 报告与回执

报告写 `report report = tree! { Report(title = "标题") [...] };`，Answer 用 UseReport(ref = report) 交付链接。title 用于 document.title 和链接名，默认取报告绑定名；正文标题用 h1、h2、h3，图表标题用 spec.title。支持 section、h1、h2、h3、p、div、span、ul、ol、li、blockquote、pre、code、strong、em、a、br、hr、UseValue；报告归档源码和 context。

Answer 的图表为 SVG 附件与 Markdown 图片，Report 内嵌图表；Table 分别为 Markdown 表格和 HTML 表格。两处分别渲染、共享同次执行的数据。submit 回执提供本次实际展示的数据文档：图表为 CSV，表格为 Markdown，UseValue 按引用列出展示值；按 answer/reports 路径与图表编号定位。根据回执理解数据，无需读取 HTML 或 SVG 附件。Answer 和各 Report 按实际展示顺序分别编号“图 1、图 2”与“表 1、表 2”；未选中分支不占编号，title 无需手写编号。

数值默认最多两位小数并去尾零，Int 保留整数。Percent(12.0) 与 Ratio(0.12) 都显示为 12%，原值、排序和计算不变；无需手动乘以 100。UseValue 用 precision = 3 覆盖数值精度（静态整数 0..12）；图表与 Table 的类型展示、精度和数据形态见图表分册。
