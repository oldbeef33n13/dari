import { createInteractionRuntime, type LinkController, type Route } from "./reactive-runtime.js";
import { pairTrends, type TrendControl } from "./trend-runtime.js";

type LineView = { destroy(): void };
declare const __DARI_LINE_UI__: {
  capabilitiesVisible?: boolean;
  mount(element: HTMLElement, payload: unknown, onStatus: (status: "ready" | "error" | "unsupported") => void,
    drill?: (row: number, signal: AbortSignal, actionId: string) => Promise<unknown>,
    host?: {
      view?: (actionId: string, parameters: object, signal: AbortSignal) => Promise<unknown>;
      followUp?: (prompt: string) => Promise<boolean>;
      link?: LinkController;
      trend?: TrendControl;
    }): LineView;
};

const loader = (window as any).__ModuleLoader__;

loader.load({
  id: "@local/dsh-plugin-dari-client",
  factory: (require: (id: string) => any) => {
    // 只能 require 宿主注入的模块；其他依赖必须在构建期打包。
    const React = require("react");
    const { MarkdownText } = require("@deepseek-ai/dsh-client-ui-primitives");

    // Reserved source contract: a host plugin pushes a `user/message` whose source carries
    // this kind; `label` names the producer and is shown verbatim above the content.
    const SOURCE_KIND = "push-to-user";
    const NODE_KIND = "push-to-user";
    const lineUI = typeof __DARI_LINE_UI__ !== "undefined" ? __DARI_LINE_UI__ : undefined;
    const timeoutMs = 15000;
    let hostContext: any;

    const textOf = (event: any): string => {
      const content = event && event.data && event.data.content;
      if (!Array.isArray(content)) return "";
      return content
        .filter((block) => block && block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("\n");
    };

    const sourceOf = (event: any): Record<string, any> => {
      const source = event && event.data && event.data.source;
      return source && typeof source === "object" ? source : {};
    };

    const labelOf = (source: Record<string, any>): string => {
      if (typeof source.label === "string" && source.label.trim() !== "") return source.label.trim();
      // No hard-coded product name: an unlabeled producer still names its own source kind.
      return typeof source.kind === "string" && source.kind !== "" ? source.kind : "";
    };

    async function readAttachment(href: string, signal: AbortSignal): Promise<string> {
      let url: URL;
      try {
        if (typeof href !== "string" || !href.trim()) throw Error();
        const reference = new URL(href, window.location.href);
        // file: names a host file. DSH reads it through the authenticated endpoint.
        if (reference.protocol === "file:") {
          if (reference.hostname && reference.hostname !== "localhost") throw Error();
          url = new URL("api/file", window.location.href);
          // A file URL includes a slash before a Windows drive letter. DSH uses native paths.
          url.searchParams.set("path", decodeURIComponent(reference.pathname).replace(/^\/(?=[A-Za-z]:\/)/, ""));
        } else url = reference;
      } catch { throw Error("附件地址无效"); }
      if (url.origin !== window.location.origin || !["http:", "https:"].includes(url.protocol)) {
        throw Error("附件必须同源");
      }
      // /api/file redirects to a versioned URL. Restrict the entire redirect chain to this origin.
      const response = await fetch(url.href, { mode: "same-origin", credentials: "same-origin", signal });
      if (!response.ok) throw Error("HTTP " + response.status);
      return response.text();
    }

    type Block = {
      id: string;
      start: number;
      original: string;
      capabilities?: string[];
      payload: { version: 1; deliveryId: string; table?: any; chart?: any };
      connect?: (element: HTMLElement, signal: AbortSignal) => LinkController;
      filterSignal?: (filter: unknown) => AbortSignal | undefined;
      revision?: () => { instance: string; sequence: number } | undefined;
      fail?: () => void;
      trend?: ReturnType<typeof pairTrends>;
    };

    // Replace only a unique, standalone generated block. Never consume a partial
    // paragraph or a Markdown example containing the same attachment text.
    function locate(text: string, original: string) {
      const start = text.indexOf(original);
      if (start < 0 || start !== text.lastIndexOf(original)) return;
      const before = text.slice(0, start);
      const after = text.slice(start + original.length);
      if ((before && !before.endsWith("\n\n")) || (after.trim() && !after.startsWith("\n\n"))) return;
      let fence = "";
      for (const [, marker, rest] of before.matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$/gm)) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence) && !rest.trim()) fence = "";
      }
      if (fence) return;
      return { start, original };
    }

    function locateFigure(text: string, id: string, imageHref: string, title: string) {
      if (typeof imageHref !== "string" || !imageHref || /[\r\n]/.test(imageHref)) return;
      const target = "](" + imageHref + ")";
      const offset = text.indexOf(target);
      if (offset < 0 || offset !== text.lastIndexOf(target)) return;
      const prefix = text.slice(text.lastIndexOf("\n", offset) + 1, offset);
      const heading = /^!\[图 ([1-9]\d*)(?:：([^\n]*))?$/.exec(prefix);
      if (!heading || id !== "chart_" + heading[1] || prefix.includes("](")) return;
      const match = locate(text, prefix + target);
      if (!match) return;
      // Only fold the exact, standalone generated caption. Later charts and
      // narrative paragraphs must stay in their original positions.
      const caption = "\n\n" + prefix.slice(2);
      const after = text.slice(offset + target.length);
      if (typeof title === "string" && heading[2] === title.replaceAll("|", "\\|").replaceAll("\n", " ") &&
          after.startsWith(caption) && (after.length === caption.length || after.startsWith("\n\n", caption.length))) {
        match.original += caption;
      }
      return match;
    }

    function locateTable(text: string, id: string, original: string) {
      if (typeof original !== "string") return;
      const heading = /^\*\*表 ([1-9]\d*)(?:：[^\r\n]*)?\*\*\n\n(?:共 \d+ 条(?:，展示(?:前)? \d+ 条)?\n\n)?/.exec(original);
      if (!heading || id !== "table_" + heading[1]) return;
      const rows = original.slice(heading[0].length).replace(/\n\n无数据$/, "").split("\n");
      if (rows.length < 2 || rows.some(row => !row.startsWith("|") || !row.endsWith("|"))) return;
      return locate(text, original);
    }

    // Accept either encoding per family. Conflicts and size limits in one
    // family must not disable the other or create duplicate React keys.
    function entries(single: unknown, list: unknown): any[] {
      if (single !== undefined) return list === undefined ? [single] : [];
      return Array.isArray(list) && list.length <= 16 ? list : [];
    }

    function matchBlocks(text: string, payload: any, deliveryId: string): Block[] {
      if (payload?.version !== 1 || payload.deliveryId !== deliveryId) return [];
      const blocks: Block[] = [];
      const tables = entries(payload.table, payload.tables);
      for (const table of tables) {
        if (typeof table?.id !== "string" || tables.some(other => other !== table &&
          (other?.id === table.id || (table.actionId && other?.actionId === table.actionId)))) continue;
        const match = locateTable(text, table.id, table.original);
        if (match) blocks.push({ ...match, id: table.id, payload: { version: 1, deliveryId, table } });
      }
      const charts = entries(payload.chart, payload.charts);
      for (const chart of charts) {
        if (typeof chart?.id !== "string" || charts.some(other => other !== chart &&
          (other?.id === chart.id || other?.imageHref === chart.imageHref))) continue;
        const match = locateFigure(text, chart.id, chart.imageHref, chart.title);
        if (match) blocks.push({ ...match, id: chart.id, payload: { version: 1, deliveryId, chart } });
      }
      const manifest = payload.manifest;
      if (manifest?.version === 1 && Array.isArray(manifest.blocks) && manifest.blocks.length <= 32) {
        for (const block of blocks) {
          const entry = manifest.blocks.find((item: any) => item?.id === block.id);
          if (!Array.isArray(entry?.actions) || !Array.isArray(entry.unavailable)) continue;
          const labels = (list: any[]) => list.slice(0, 32).filter(text =>
            typeof text === "string" && text.length && text.length <= 128);
          const groups = [["default","基础操作"],["inferred","自动推导"],["declared","显式声明"]];
          const lines = groups.flatMap(([origin, title]) => {
            const values = labels(entry.actions.filter((a: any) => a?.origin === origin).map((a: any) => a.label));
            return values.length ? [title + " · " + values.join("、")] : [];
          });
          block.capabilities = [...lines, ...labels(entry.unavailable)];
        }
      }
      return blocks.sort((a, b) => a.start - b.start);
    }

    function sameLabels(values: unknown, labels: string[]) {
      return Array.isArray(values) && values.length === labels.length && labels.every((s, i) => s === values[i]);
    }

    // Check the actual displayed order too. A shared text label alone is never
    // evidence that a plotted mark can filter a particular detail table.
    function linkedLabels(chart: any): string[] | undefined {
      const labels = chart?.link?.labels;
      if (chart?.kind !== "figure" || !Array.isArray(labels) || !labels.length || labels.length > 110 ||
          !labels.every(s => typeof s === "string" && s.trim() && s.length <= 512) ||
          new Set(labels).size !== labels.length) return;
      const { type, option } = chart.figure ?? {};
      const series = option?.series;
      if (!Array.isArray(series) || series.length !== 1 || !Array.isArray(series[0]?.data) ||
          series[0].data.length !== labels.length) return;
      if (type === "PieChart" && series[0].type === "pie" &&
          labels.every((s, i) => series[0].data[i]?.name === s)) return labels.slice();
      if (type === "BarChart" && series[0].type === "bar") {
        const axes = [option.xAxis, option.yAxis].map(a => Array.isArray(a) ? a[0] : a);
        const categories = axes.filter(a => a?.type === "category");
        if (categories.length === 1 && sameLabels(categories[0].data, labels)) return labels.slice();
      }
    }

    function linkBlocks(blocks: Block[], scope: AbortSignal, plan: any) {
      // A missing plan denotes a legacy attachment. A malformed new plan may
      // never fall through to the legacy "apply to all tables" behavior.
      for (const block of blocks) {
        const line = block.payload.chart;
        if (!line?.trend || block.trend || line.kind) continue;
        const peer = blocks.find(item => item.id === line.trend.peer);
        if (!peer?.payload.chart || peer.payload.chart.kind || peer.trend) continue;
        block.trend = peer.trend = pairTrends(line, peer.payload.chart, scope);
      }
      const reactive = plan !== undefined;
      if (reactive && (plan?.version !== 1 || !Array.isArray(plan.bindings) || plan.bindings.length > 256)) return;
      const routes = new Map<string, Route>();
      const tables = new Set<string>();
      for (const { id, payload: { chart } } of blocks) {
        const labels = linkedLabels(chart);
        if (!labels) continue;
        const declared = chart.link.targets;
        if (!Array.isArray(declared) || declared.length > 16 || new Set(declared).size !== declared.length) continue;
        const targets = blocks.filter(({ id: target, payload: { table } }) => {
          if (!declared.includes(target) || !table || table.snapshot || typeof table.actionId !== "string" ||
              !table.actionId.trim() || !Array.isArray(table.links) || table.links.length > 16) return false;
          const links = table.links.filter((item: any) => item?.chartId === id);
          return links.length === 1 && links[0].dimension === chart.link.dimension && sameLabels(links[0].labels, labels);
        }).map(block => block.id).sort((a, b) => declared.indexOf(a) - declared.indexOf(b));
        if (!targets.length) continue;
        const dimension = /^dimension_[1-9]\d*$/.test(chart.link.dimension) ? chart.link.dimension : "legacy";
        if (reactive) {
          const bindings = plan.bindings.filter((b: any) => b?.source === id);
          const explicit = chart.link.explicit;
          if (dimension === "legacy" || targets.length !== declared.length || bindings.length !== targets.length ||
              !bindings.every((b: any, i: number) => b.target === targets[i] && b.dimension === dimension &&
                b.origin === (Array.isArray(explicit) && explicit.includes(b.target) ? "declared" : "inferred"))) continue;
        }
        routes.set(id, { targets, labels, dimension });
        for (const target of targets) tables.add(target);
      }
      if (!routes.size) return;

      const runtime = createInteractionRuntime(routes, scope, reactive);
      for (const block of blocks) {
        const { id } = block;
        if (!routes.has(id) && !tables.has(id)) continue;
        if (tables.has(id)) {
          block.filterSignal = filter => runtime.filterSignal(id, filter);
          block.revision = () => runtime.revision(id);
        }
        block.connect = (element, signal) => runtime.connect(id, element, signal);
        block.fail = () => runtime.fail(id);
      }
    }

    function InteractiveBlock({ block, sessionId, visible, setReady }: {
      block: Block; sessionId?: string; visible: boolean; setReady: (update: (ids: Set<string>) => Set<string>) => void;
    }) {
      const target = React.useRef(null);
      const { id: chartId, payload } = block;
      const { table, deliveryId } = payload;
      React.useEffect(() => {
        if (!target.current || !lineUI) return;
        const controller = new AbortController();
        const { signal } = controller;
        let view: LineView | undefined;
        const timer = setTimeout(fallback, timeoutMs);
        function show(active: boolean) {
          setReady(ids => {
            if (ids.has(chartId) === active) return ids;
            const next = new Set(ids);
            if (active) next.add(chartId);
            else next.delete(chartId);
            return next;
          });
        }
        function dispose() {
          if (signal.aborted) return;
          controller.abort();
          clearTimeout(timer);
          try { view?.destroy(); } catch { /* A failed adapter must not interrupt sibling cleanup. */ }
        }
        function fallback() {
          if (signal.aborted) return;
          show(false);
          dispose();
          block.fail?.();
        }
        const remote = table ? !table.snapshot && typeof table.actionId === "string" : payload.chart.kind === undefined;
        const profiles = new Set<string>();
        function remember(page: any) {
          const columns = Array.isArray(page?.entities) && page.entities.length <= 13 ? page.entities : [];
          for (const ids of [page?.profileIds, page?.alarmIds, ...columns.map((c: any) => c?.ids)]) {
            if (Array.isArray(ids) && ids.length <= (table?.snapshot ? 110 : 100))
              for (const id of ids) if (typeof id === "string" && id.length <= 256) profiles.add(id);
          }
          if (Array.isArray(page?.links) && page.links.length <= 128)
            for (const link of page.links) if (typeof link?.profileId === "string" && link.profileId.length <= 256)
              profiles.add(link.profileId);
          while (profiles.size > 4096) profiles.delete(profiles.values().next().value!);
        }
        remember(table);
        const breakdown = payload.chart?.kind === "figure" && payload.chart.figure?.type === "BarChart" &&
          !payload.chart.link && payload.chart.breakdown;
        if (Array.isArray(breakdown?.ids) && breakdown.ids.length <= 110 &&
            breakdown.ids.length === breakdown.labels?.length && breakdown.ids.length === breakdown.counts?.length &&
            breakdown.ids.every((id: unknown) => typeof id === "string" && id.length && id.length <= 256)) {
          for (const id of breakdown.ids) profiles.add(id);
        }
        const action = sessionId && (remote || ((table?.snapshot === true || breakdown) && profiles.size > 0)) ?
          async (actionId: string, parameters: object, request: AbortSignal) => {
            const page = "action" in parameters && parameters.action === "page";
            const profile = "action" in parameters && parameters.action === "profile" && Object.keys(parameters).length === 1;
            if (signal.aborted || request.aborted || !actionId || (breakdown && (!profile || !profiles.has(actionId))) ||
                (table ? (profile ? !profiles.has(actionId) :
                !remote || !page || table.actionId !== actionId) : page)) {
              throw Error("交互动作无效");
            }
            if (page && (!("page" in parameters) || typeof parameters.page !== "number" ||
                !Number.isSafeInteger(parameters.page) || parameters.page < 0 ||
                Object.keys(parameters).some(key => !["action", "page", "filter", "search"].includes(key) &&
                  !(Array.isArray(table.columns) && ["size", "sort", "columnFilters", "facet", "language", "exportOnly"].includes(key))))) {
              throw Error("无效的表格分页请求");
            }
            if ("search" in parameters) {
              const search = parameters.search;
              if (!page || table.search !== true || typeof search !== "string" || !search || search.length > 128 ||
                  search !== search.trim() || /[\p{Cc}\u2028\u2029]/u.test(search)) throw Error("无效的表格搜索");
            }
            const trend = "action" in parameters && parameters.action === "trend";
            if (trend && (!block.trend || payload.chart?.trend?.actionId !== actionId)) throw Error("无效的趋势查询");
            const signals = [signal, request];
            if ("filter" in parameters && parameters.filter !== undefined) {
              const filtered = page && block.filterSignal?.(parameters.filter);
              if (!filtered) throw Error("无效的图表筛选");
              signals.push(filtered);
            }
            const revision = page && !("facet" in parameters) && !("exportOnly" in parameters) ?
              block.revision?.() : undefined;
            const combined = AbortSignal.any(signals);
            const url = new URL("api/dari/drill/" + encodeURIComponent(sessionId), window.location.href);
            const response = await fetch(url.href, {
              method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "error",
              signal: combined,
              headers: { "Content-Type": "application/json", "X-Dari-Action": "drill" },
              body: JSON.stringify({ ...parameters, ...(!trend && { revision }), version: 1, sessionId, deliveryId, chartId, actionId }),
            });
            if (!response.ok) throw Error("明细不可用，请重新查询");
            const data = await response.json();
            combined.throwIfAborted();
            if (page || profile) remember(data);
            return data;
          } : undefined;
        const drill = !table && !breakdown && action ? (row: number, signal: AbortSignal, actionId: string) =>
          action(actionId, { row }, signal) : undefined;
        const followUp = !table && sessionId ? async (prompt: string) => {
          if (signal.aborted || !target.current || !prompt.trim()) return false;
          const binding = hostContext?.sessions?.binding(sessionId);
          const input = hostContext?.conversation?.input;
          if (!binding || !input) return false;
          const applied = input.requestDraftInitialization(binding, { prompt, whenDraftExists: "append" });
          if (applied !== "applied") return false;
          try { input.for(binding.ctx)?.focus(); } catch { /* The draft is already saved. */ }
          return true;
        } : undefined;
        try {
          view = lineUI.mount(target.current, payload, status => {
            if (signal.aborted) return;
            if (status !== "ready") return fallback();
            clearTimeout(timer);
            show(true);
          }, drill, { view: action, followUp, link: block.connect?.(target.current, signal),
            trend: action && block.trend?.(chartId, action, signal) });
          // An adapter may report failure synchronously, before it returns its handle.
          if (signal.aborted) view.destroy();
        } catch { fallback(); }
        return dispose;
      }, [block, sessionId, setReady]);

      return React.createElement("div", null,
        React.createElement("div", {
          ref: target, "aria-hidden": !visible,
          style: visible ? undefined : { position: "absolute", top: 0, width: "100%", visibility: "hidden" },
        }),
        visible && React.createElement("details", null,
          React.createElement("summary", { style: {
            width: "fit-content", cursor: "pointer", fontSize: "13px", lineHeight: "22px",
            color: "var(--dsw-alias-label-secondary, currentColor)",
          } }, table ? "查看原表" : "查看原图"),
          React.createElement(MarkdownText, { text: block.original })),
        visible && block.capabilities?.length && lineUI?.capabilitiesVisible !== false ? React.createElement("details", {
          "data-dari-capabilities": "",
          style: { fontSize: "13px", lineHeight: "22px", color: "var(--dsw-alias-label-secondary, currentColor)" }
        }, React.createElement("summary", { style: { width: "fit-content", cursor: "pointer" } }, "查看交互能力"),
        ...block.capabilities.map((line, key) => React.createElement("div", { key }, line))) : null,
      );
    }

    function InteractiveAnswer({ text, href, deliveryId, sessionId }: { text: string; href: string; deliveryId: string; sessionId?: string }) {
      const answer = text.replaceAll("\r\n", "\n");
      const [blocks, setBlocks] = React.useState([]);
      const [ready, setReady] = React.useState(new Set<string>());
      React.useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        readAttachment(href, signal).then(content => {
          if (signal.aborted) return;
          const payload = JSON.parse(content);
          const blocks = matchBlocks(answer, payload, deliveryId);
          if (sessionId) linkBlocks(blocks, signal, payload.reactive);
          setBlocks(blocks);
        }).catch(() => { /* The full Markdown remains available. */ }).finally(() => clearTimeout(timer));
        return () => { clearTimeout(timer); controller.abort(); };
      }, [answer, href, deliveryId, sessionId]);

      // Cut Markdown only at ready blocks, so unmatched, pending or failed blocks
      // remain part of the original narrative. Stable keys preserve mounted views.
      const children: any[] = [];
      let cursor = 0;
      function markdown(value: string) {
        const part = ready.size ? value.replace(/^\n+|\n+$/g, "") : value;
        if (part) children.push(React.createElement(MarkdownText, { key: "md-" + cursor, text: part }));
      }
      for (const block of blocks as Block[]) {
        const visible = ready.has(block.id);
        if (visible) {
          markdown(answer.slice(cursor, block.start));
          cursor = block.start + block.original.length;
        }
        children.push(React.createElement(InteractiveBlock, { key: block.id, block, sessionId, visible, setReady }));
      }
      markdown(ready.size ? answer.slice(cursor) : text);
      return React.createElement("div", { style: { position: "relative" } }, ...children);
    }

    // UseValue puts a single value in Markdown emphasis. Compare the spelling,
    // including signs, decimal places and units, without rounding or coercion.
    function scalar(text: string): string | undefined {
      return /^(\*{0,2})([+-]?\d+(?:\.\d+)?%?)\1$/.exec(text.trim())?.[2];
    }

    // Only fold our own attachment, after Chat has published a durable reply.
    // The built-in assistant node still owns streaming, copy, branching and replay.
    function ScalarDelivery({ node, value, text, original, useTurnData, useChat }: any): any {
      const tail = useTurnData("turn-tail");
      const duplicate = useChat((snapshot: any) => {
        const reply = tail?.closing;
        const final = reply?.finalNode;
        const turn = node.location?.turn?.turn;
        if (!Number.isSafeInteger(turn) || tail?.turn !== turn || tail.branchUnavailable !== false ||
            reply?.status !== "settled" || reply.turn !== turn || final?.turn !== turn ||
            !final.messageId || final.interrupted || !(final.seq > node.data.seq)) return false;
        const location = snapshot?.timeline?.turns?.get?.(turn);
        if (location?.status !== "closed" || !location.start || location.end?.data?.reason?.kind !== "completed") return false;
        if (!Array.isArray(reply.blocks)) return false;
        const blocks = reply.blocks.filter((block: any) => block?.kind !== "reasoning");
        if (blocks.length !== 1 || blocks[0]?.kind !== "text" || typeof blocks[0].text !== "string" ||
            scalar(blocks[0].text) !== value) return false;
        // Resolve adjacency from this session's turn, never from DOM order or
        // a previous render. A second delivery or intervening input is ambiguous.
        const keys = snapshot.locations?.getTurn?.(turn);
        if (!Array.isArray(keys)) return false;
        const index = keys.indexOf(node.key);
        if (index < 0) return false;
        let found = false;
        for (const [i, key] of keys.entries()) {
          const row = snapshot.nodes?.get?.(key);
          if (!row || (row.kind === NODE_KIND && key !== node.key)) return false;
          if (i <= index || row.visibility === "hidden" || row.kind === "turn-process" || row.kind === "turn-tail") continue;
          if (found || row.kind !== "assistant-step" || row.visibility !== "visible" ||
              row.data?.finalNode?.seq !== final.seq) return false;
          found = true;
        }
        return found;
      });
      return duplicate ? React.createElement("details", { style: { marginBottom: "8px" } },
        React.createElement("summary", { style: { cursor: "pointer", width: "fit-content", fontSize: "13px" } },
          "dari · 查看原始交付"),
        React.createElement(MarkdownText, { text })) : original;
    }

    function VerifiedCard({node,useChat,sessionId}:any){
      const h=React.createElement;
      const packet=node.data.source.verified;
      const {frame,deliveryId}=packet;
      const {table,labels,scope,prompt}=frame;
      const [selected,select]=React.useState(null);
      const [focus,setFocus]=React.useState(null);
      const [notice,setNotice]=React.useState('');
      const root=React.useRef(null);
      // Read all frames for this turn in a single subscription. Do not
      // cache by turn length: replacement and failed frames must be visible.
      const previous=React.useRef(null);
      const {detail,final,failed,closed}=useChat((snapshot:any)=>{
        const turn=node.location?.turn?.turn;
        const closed=snapshot.timeline?.turns?.get?.(turn)?.status==='closed';
        let detail=null,final=null,failed=null;
        for(const key of snapshot.locations?.getTurn?.(turn)??[]){
          const other=snapshot.nodes.get(key)?.data?.source?.verified;
          if(other?.sessionId!==sessionId||other.deliveryId!==deliveryId)continue;
          const value=other.frame;
          if(value?.kind==='failed')failed??=value;
          if(value?.ref!==table.ref)continue;
          if(value.kind==='detail')detail??=value.detail;
          if(value.kind==='final')final??=value;
        }
        const old=previous.current;
        if(old&&old.detail===detail&&old.final===final&&old.failed===failed&&old.closed===closed)return old;
        return previous.current={detail,final,failed,closed};
      });
      // Retain the original verified packet, summary and navigation. Reclaim
      // only off-screen row elements, keeping the measured height and scroll.
      const [spacer,park]=React.useState(0);
      const gridRef=React.useRef(null);
      const scroll=React.useRef(null);
      React.useEffect(()=>{
        const card=root.current;
        if(!card||!final||failed||typeof IntersectionObserver==='undefined')return;
        let active=true;
        const observer=new IntersectionObserver(entries=>{
          if(!active)return;
          const entry=entries.at(-1);
          if(!entry||entry.isIntersecting){park(0);return}
          const grid=gridRef.current;
          if(!grid||card.contains(document.activeElement))return;
          const height=grid.getBoundingClientRect().height;
          if(height>0){
            scroll.current={top:grid.scrollTop,left:grid.scrollLeft};
            park(height);
          }
        },{rootMargin:'600px 0px'});
        observer.observe(card);
        return ()=>{active=false;observer.disconnect()};
      },[!!final,!!failed,deliveryId]);
      const hidden=!!spacer&&!!final&&!failed;
      React.useLayoutEffect(()=>{
        if(!hidden&&scroll.current&&gridRef.current){
          gridRef.current.scrollTop=scroll.current.top;
          gridRef.current.scrollLeft=scroll.current.left;
          scroll.current=null;
        }
      },[hidden]);
      const keys=table.columns.slice(1,-5);
      const title=(k:string)=>Object.hasOwn(labels,k)&&typeof labels[k]==='string'?labels[k]:k;
      const format=(v:any)=>v==null?'未知':typeof v==='object'?JSON.stringify(v):String(v);
      const button=(text:string,click:()=>void)=>h('button',{type:'button',key:text,onClick:click,
        style:{padding:'4px 9px',borderRadius:6,border:'1px solid #879ab677',cursor:'pointer',margin:'2px 4px 2px 0',fontSize:13}},text);
      const jump=(row:number)=>{
        park(0);select(null);setFocus(row);
        requestAnimationFrame(()=>{
          const el=root.current?.querySelector('[data-point="'+row+'"]');
          el?.scrollIntoView({block:'center'});el?.focus({preventScroll:true});
        });
      };
      function draft(row:any[]){
        const input=hostContext?.conversation?.input;
        const binding=hostContext?.sessions?.binding(sessionId);
        const index=keys.indexOf(scope.field)+1;
        const normalized=prompt.replace(/\s/g,'');
        const parts=normalized.split(scope.prefix);
        const end=parts[1]?.indexOf(scope.suffix)??-1;
        const value=String(row[index]);
        if(!binding||!input||!index||parts.length!==2||end<=0||!value||value.includes(scope.suffix)||
          !/^[\p{L}\p{N}_.:-]{1,90}$/u.test(value))return setNotice('请手动填写追问');
        const next=parts[0]+scope.prefix+value+parts[1].slice(end);
        const result=input.requestDraftInitialization(binding,{prompt:next,whenDraftExists:'append'});
        if(result==='applied'){
          input.for(binding.ctx)?.focus();
          setNotice('已带入输入框，请核对后发送');
        }else setNotice('未修改草稿，请手动填写追问');
      }
      function summary(){
        if(table.truncated||!table.summaryRows.length)return final.summary;
        const lines=table.summaryRows.map((id:number)=>{
          const row=table.table[id], [n,d,u,miss,r]=row.slice(-5);
          return h('div',{key:id,style:{marginTop:5}},
            button('定位 '+row.slice(1,-5).join(' / '),()=>jump(id)),
            h('strong',null,d===0?'分母为零，占比未知':n+'/'+d+' · '+(100*r).toFixed(2)+'%'),
            ' 　未命中 '+miss+'　未知 '+u);
        });
        return h('div',null,h('strong',null,'核验摘要'),'　未知计入分母，不计入分子。各行独立计算。',
          table.summaryRows.length===10?'最多列出 10 行。':'',...lines);
      }
      const cell={padding:'6px 8px',whiteSpace:'nowrap',borderBottom:'1px solid #879ab635',textAlign:'left'};
      function grid(columns:string[],rows:any[][],points:boolean){
        return h('div',{ref:gridRef,style:{overflow:'auto',maxHeight:345,margin:'10px 0'}},h('table',{style:{width:'100%',fontSize:13}},
          h('thead',null,h('tr',null,...columns.map((k,i)=>h('th',{key:i,style:{...cell,position:'sticky',top:0,background:'var(--dsw-alias-bg-base, Canvas)'}},title(k))),points&&h('th',{style:cell},'操作'))),
          h('tbody',null,...rows.map((row,i)=>h('tr',{key:i,'data-point':points?row[0]:undefined,tabIndex:-1,
            style:{scrollMarginTop:50,background:points&&row[0]===focus?'#5299e32b':undefined}},
            ...row.map((v,j)=>h('td',{key:j,style:cell},points&&j===columns.length-1&&v!==null?(100*v).toFixed(2)+'%':format(v))),
            points&&h('td',{style:cell},
              detail?.row===row[0]&&button('查看明细',()=>{select(row[0]);setFocus(row[0])}),
              scope&&!table.truncated&&table.summaryRows.includes(row[0])&&button('带入追问',()=>draft(row))))))));
      }
      const open=detail&&selected===detail.row;
      const fields:string[]=open?Array.from(new Set<string>(detail.members.flatMap((m:any)=>Object.keys(m)))):[];
      return h('section',{ref:root,'data-dari-delivery':deliveryId,style:{padding:'14px',borderRadius:12,
        maxWidth:'100%',border:'1px solid #879ab655',margin:'10px 0',lineHeight:1.65}},
        h('strong',null,open?'参与明细 · '+table.table[selected].slice(1,-5).join(' / '):
          '查询结果 · '+table.shown+' / '+table.total+' 行'),
        open&&button('返回统计',()=>jump(selected)),
        hidden?h('div',{'data-dari-spacer':true,style:{height:spacer,margin:'10px 0'}},
          button('显示表格',()=>park(0))):
        open?grid(fields,detail.members.map((m:any)=>fields.map(k=>m[k])),false):grid(table.columns,table.table,true),
        h('div',{role:'status',style:{fontSize:13}},(failed||closed&&!final?'本轮未完成核验':final?final.fallback?'已采用核验摘要':'核验完成':'正在核验')+(notice?' · '+notice:'')),
        final&&h('div',{'data-verified-summary':true,style:{marginTop:8,padding:10,background:'#5299e310',borderRadius:8}},
          summary(),final.detailStatus==='unavailable'&&h('p',null,'未取得指定分组明细')));
    }

    const StableCard=React.memo?React.memo(VerifiedCard,(a:any,b:any)=>
      a.sessionId===b.sessionId&&a.useChat===b.useChat&&
      a.node.location?.turn?.turn===b.node.location?.turn?.turn&&
      a.node.data.source.verified===b.node.data.source.verified):VerifiedCard;

    function DeliveryMessage(props:any){
      const source=props.node?.data?.source;
      const packet=source?.verified;
      if(!packet||packet.version!==1||source.kind!==SOURCE_KIND||source.label!=='dari')
        return MarkdownMessageView(props);
      if(!props.sessionId||packet.sessionId!==props.sessionId)return null;
      if(packet.frame.kind==='question')return React.createElement('p',{'data-dari-question':true},packet.frame.question);
      if(packet.frame.kind!=='table')return null;
      return React.createElement(StableCard,{...props,key:JSON.stringify([props.sessionId,packet.deliveryId,packet.frame.table.ref])});
    }

    function MarkdownMessageView(props: any): any {
      const data = props && props.node && props.node.data ? props.node.data : {};
      const inline = typeof data.text === "string" ? data.text : "";
      const source = data.source && typeof data.source === "object" ? data.source : {};
      const { href, interaction } = source;
      const [attachment, setAttachment] = React.useState(null);
      React.useEffect(() => {
        if (!href) return;
        const controller = new AbortController();
        const { signal } = controller;
        const timer = setTimeout(() => {
          controller.abort();
          setAttachment({ href, problem: "交付加载超时" });
        }, timeoutMs);
        readAttachment(href, signal).then(text => {
          if (!signal.aborted) setAttachment({ href, text });
        }).catch(error => {
          if (!signal.aborted) setAttachment({ href, problem: "交付加载失败：" + error.message });
        }).finally(() => clearTimeout(timer));
        return () => { clearTimeout(timer); controller.abort(); };
      }, [href]);
      const loaded = href && attachment?.href === href ? attachment : null;
      const text = href ? loaded?.problem ?? loaded?.text ?? "正在加载交付…" : inline;
      const interactive = lineUI && loaded?.text && source.kind === SOURCE_KIND && source.label === "dari" &&
        interaction?.version === 1 && typeof data.messageId === "string" && data.messageId &&
        interaction.deliveryId === data.messageId && typeof interaction.href === "string" &&
        interaction.href && interaction.href !== href;
      const label = labelOf(source);
      const labelled = label !== "" && label !== SOURCE_KIND;
      const original = React.createElement(
        "div",
        { style: { maxWidth: "100%", marginBottom: "14px" } },
        React.createElement(
          "div",
          {
            style: interactive ? { minWidth: 0 } : {
              padding: "10px 14px 12px",
              margin: "2px 0 0",
              borderRadius: "10px",
              background: "var(--dsw-alias-markdown-code-block, #f2f5f9)",
            },
          },
          labelled
            ? React.createElement(
                "div",
                {
                  style: {
                    marginBottom: "6px",
                    color: "var(--dsw-alias-label-tertiary, #8494a5)",
                    fontSize: "12px",
                    letterSpacing: "0.2px",
                  },
                },
                label,
              )
            : null,
          interactive ? React.createElement(InteractiveAnswer, {
            key: JSON.stringify([data.messageId, href, interaction.href, props.sessionId]),
            text, href: interaction.href, deliveryId: data.messageId, sessionId: props.sessionId,
          }) : React.createElement(MarkdownText, { text }),
        ),
      );
      const value = source.kind === SOURCE_KIND && source.label === "dari" && interaction === undefined &&
        data.messageId && loaded?.text ? scalar(loaded.text) : undefined;
      if (value === undefined || typeof props.useTurnData !== "function" || typeof props.useChat !== "function") return original;
      return React.createElement(ScalarDelivery, {
        node: props.node, value, text, original, useTurnData: props.useTurnData, useChat: props.useChat,
      });
    }

    const definition = {
      kind: NODE_KIND,
      target: "chat",
      match: (event: any): any => {
        if (!event || event.type !== "user/message") return null;
        const data = event.data;
        if (!data || data.role !== "user") return null;
        if (!data.source || data.source.kind !== SOURCE_KIND) return null;
        return { id: String(data.id), role: "start", exclusive: true };
      },
      start: (_context: any, match: { event: any }): any => ({
        seq: match.event.seq,
        messageId: match.event.data.id,
        text: textOf(match.event),
        source: sourceOf(match.event),
      }),
      publication: () => "immediate",
      buildViewNode: (context: any): any => {
        const state = context.state;
        if (!state || typeof state.text !== "string") return null;
        const event = context.start && context.start.event;
        const source = (event && event.data && event.data.source) || state.source || {};
        return {
          key: context.key,
          kind: NODE_KIND,
          id: context.id,
          target: "chat",
          anchorSeq: state.seq,
          location: context.start && context.start.location,
          visibility: "visible",
          groupTree: "turn",
          data: { seq: state.seq, text: state.text, source, messageId: event?.data?.id ?? state.messageId },
        };
      },
    };

    function apply(ctx: any): void {
      hostContext = ctx;
      ctx.uiConversation.events.register({ ...definition, match: { "user/message": definition.match } });
      ctx.slots.inject("conversation.chat.node", () =>
        ctx.slots.register({ name: "conversation.chat.node", key: NODE_KIND }, DeliveryMessage));
    }

    return { apply, inject: ["uiConversation", "slots", "sessions", "conversation"] };
  }
});
