type LineView = { destroy(): void };
type SelectionState = Readonly<{ chartId: string; index: number; targets: readonly string[]; label: string }> | null;
type Picked = NonNullable<SelectionState>;
type Listener = (selection: SelectionState | readonly Picked[]) => void;
type LinkController = {
  select(chartId: string, index: number): void;
  clear(chartId?: string): void;
  reveal(tableId: string): boolean;
  subscribe(callback: Listener): () => void;
};
declare const __DARI_LINE_UI__: {
  capabilitiesVisible?: boolean;
  mount(element: HTMLElement, payload: unknown, onStatus: (status: "ready" | "error" | "unsupported") => void,
    drill?: (row: number, signal: AbortSignal, actionId: string) => Promise<unknown>,
    host?: {
      view?: (actionId: string, parameters: object, signal: AbortSignal) => Promise<unknown>;
      followUp?: (prompt: string) => Promise<boolean>;
      link?: LinkController;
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
      filterSignal?: (filter: any) => AbortSignal | undefined;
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
      const heading = /^\*\*表 ([1-9]\d*)(?:：[^\r\n]*)?\*\*\n\n(?:共 \d+ 条(?:，展示 \d+ 条)?\n\n)?/.exec(original);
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

    function linkBlocks(blocks: Block[], scope: AbortSignal) {
      const routes = new Map<string, { targets: string[]; labels: string[]; dimension: string }>();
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
        routes.set(id, { targets, labels, dimension });
        for (const target of targets) tables.add(target);
      }
      if (!routes.size) return;

      // Per Answer, not per chart ID: different messages reuse the same IDs.
      const mounted = new Map<string, { element: HTMLElement; callbacks: Set<Listener> }>();
      let current: Picked[] = [];
      const pending = new Map<string, AbortController>();
      const forBlock = (id: string, items: Picked[]) => items.filter(item =>
        item.chartId === id || item.targets.includes(id));
      scope.addEventListener("abort", () => {
        mounted.clear();
        for (const item of pending.values()) item.abort();
        pending.clear();
      }, { once: true });
      function notify(id: string, callback: Listener) {
        const items = forBlock(id, current);
        try { callback(items.length > 1 ? items : items[0] ?? null); }
        catch { /* A broken renderer cannot silence its siblings. */ }
      }
      function publish(next: Picked[]) {
        if (scope.aborted) return;
        const previous = current;
        current = next;
        for (const [id, {callbacks}] of mounted) {
          const before = forBlock(id, previous), after = forBlock(id, next);
          if (before.length === after.length && before.every((v, i) => v === after[i])) continue;
          pending.get(id)?.abort();
          pending.set(id, new AbortController());
          for (const callback of [...callbacks]) {
            if (current !== next) return;
            if (callbacks.has(callback)) notify(id, callback);
          }
        }
      }
      for (const block of blocks) {
        const { id } = block;
        const route = routes.get(id);
        if (!route && !tables.has(id)) continue;
        if (!route) block.filterSignal = filter => {
          const refs = Array.isArray(filter) ? filter : [filter];
          const active = forBlock(id, current);
          return active.length && active.length === refs.length && active.every((item, i) =>
            refs[i]?.chartId === item.chartId && refs[i].index === item.index && Object.keys(refs[i]).length === 2)
            ? pending.get(id)?.signal : undefined;
        };
        block.connect = (element, signal) => {
          const callbacks = new Set<Listener>();
          mounted.set(id, { element, callbacks });
          pending.set(id, new AbortController());
          const active = () => !signal.aborted && !scope.aborted;
          signal.addEventListener("abort", () => {
            mounted.delete(id);
            callbacks.clear();
            pending.get(id)?.abort();
            pending.delete(id);
            publish(current.filter(item => item.chartId !== id && item.targets.some(target => mounted.has(target))));
          }, { once: true });
          return {
            select(chartId, index) {
              if (!active() || !route || id !== chartId || !Number.isSafeInteger(index) ||
                  index < 0 || index >= route.labels.length) return;
              const targets = route.targets.filter(target => mounted.has(target));
              if (!targets.length) return;
              const next = current.filter(item => {
                const other = routes.get(item.chartId);
                return other?.dimension !== route.dimension ||
                  (route.dimension !== "legacy" && !item.targets.some(t => targets.includes(t)));
              });
              if (!current.some(item => item.chartId === id && item.index === index))
                next.push(Object.freeze({ chartId, index, label: route.labels[index], targets: Object.freeze(targets) }));
              publish(next);
            },
            clear(chartId) {
              if (!active()) return;
              const own = forBlock(id, current);
              publish(current.filter(item => !own.includes(item) || (chartId && chartId !== item.chartId)));
            },
            reveal(tableId) {
              if (!active() || !current.some(item => item.chartId === id && item.targets.includes(tableId))) return false;
              const target = mounted.get(tableId)?.element;
              if (!target?.isConnected) return false;
              target.scrollIntoView({ block: "center", behavior: "smooth" });
              return true;
            },
            subscribe(callback) {
              if (active()) {
                callbacks.add(callback);
                notify(id, callback);
              }
              return () => { callbacks.delete(callback); };
            },
          };
        };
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
        const action = sessionId && (remote || (table?.snapshot === true && profiles.size > 0)) ?
          async (actionId: string, parameters: object, request: AbortSignal) => {
            const page = "action" in parameters && parameters.action === "page";
            const profile = "action" in parameters && parameters.action === "profile" && Object.keys(parameters).length === 1;
            if (signal.aborted || request.aborted || !actionId || (table ? (profile ? !profiles.has(actionId) :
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
            const signals = [signal, request];
            if ("filter" in parameters && parameters.filter !== undefined) {
              const filtered = page && block.filterSignal?.(parameters.filter);
              if (!filtered) throw Error("无效的图表筛选");
              signals.push(filtered);
            }
            const url = new URL("api/dari/drill/" + encodeURIComponent(sessionId), window.location.href);
            const response = await fetch(url.href, {
              method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "error",
              signal: AbortSignal.any(signals),
              headers: { "Content-Type": "application/json", "X-Dari-Action": "drill" },
              body: JSON.stringify({ ...parameters, version: 1, sessionId, deliveryId, chartId, actionId }),
            });
            if (!response.ok) throw Error("明细不可用，请重新查询");
            const data = await response.json();
            if ((page || profile) && !signal.aborted && !request.aborted) remember(data);
            return data;
          } : undefined;
        const drill = !table && action ? (row: number, signal: AbortSignal, actionId: string) =>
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
          }, drill, { view: action, followUp, link: block.connect?.(target.current, signal) });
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
          const blocks = matchBlocks(answer, JSON.parse(content), deliveryId);
          if (sessionId) linkBlocks(blocks, signal);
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
        ctx.slots.register({ name: "conversation.chat.node", key: NODE_KIND }, MarkdownMessageView));
    }

    return { apply, inject: ["uiConversation", "slots", "sessions", "conversation"] };
  }
});
