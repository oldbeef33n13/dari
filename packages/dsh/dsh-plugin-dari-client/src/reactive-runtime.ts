// An Answer owns one runtime. A mount is only a subscription, never the owner
// of a filter. All IDs refer to the delivered projection, not to query symbols.
type Picked = Readonly<{ chartId: string; index: number; targets: readonly string[]; label: string }>;
type Listener = (selection: Picked | readonly Picked[] | null) => void;
export type LinkController = {
  targets?: readonly string[];
  target?(): string | undefined;
  setTarget?(tableId: string): void;
  select(chartId: string, index: number, targetId?: string): void;
  clear(chartId?: string): void;
  reveal(tableId: string): boolean;
  subscribe(callback: Listener): () => void;
};
export type Route = { targets: string[]; labels: string[]; dimension: string };
type Mount = { element: HTMLElement; callbacks: Set<Listener> };

export function createInteractionRuntime(routes: Map<string, Route>, scope: AbortSignal, reactive: boolean) {
  const mounts = new Map<string, Mount>();
  const targets = new Map<string, string>();
  const failed = new Set<string>();
  const pending = new Map<string, AbortController>();
  const sequences = new Map<string, number>();
  const instance = reactive ? Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("") : undefined;
  let current: Picked[] = [];
  const forBlock = (id: string, items: Picked[]) => items.filter(item =>
    item.chartId === id || item.targets.includes(id));
  scope.addEventListener("abort", () => {
    mounts.clear();
    for (const item of pending.values()) item.abort();
    pending.clear();
    targets.clear();
    sequences.clear();
    current = [];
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
    for (const [id, {callbacks}] of mounts) {
      const before = forBlock(id, previous), after = forBlock(id, next);
      // A chart can lose one of its targets without changing another table's predicate.
      if (before.length === after.length && before.every((v, i) => v === after[i] ||
        (!routes.has(id) && v.chartId === after[i].chartId && v.index === after[i].index))) continue;
      pending.get(id)?.abort();
      pending.set(id, new AbortController());
      for (const callback of [...callbacks]) {
        if (current !== next) return;
        if (callbacks.has(callback)) notify(id, callback);
      }
    }
  }

  function removeTargets(item: Picked, drop: readonly string[]): Picked[] {
    const keep = item.targets.filter(t => !drop.includes(t));
    if (keep.length === item.targets.length) return [item];
    return keep.length ? [Object.freeze({ ...item, targets: Object.freeze(keep) })] : [];
  }

  // Replace only the affected (table, dimension) slots. A source with an
  // explicit new destination relinquishes its previous slot in the same commit.
  function apply(chartId: string, index: number, route: Route, to: string[], toggle: boolean) {
    const next = current.filter(item => item.chartId !== chartId);
    if (toggle && current.some(item => item.chartId === chartId && item.index === index &&
        item.targets.length === to.length && to.every(t => item.targets.includes(t)))) return publish(next);
    const result = next.flatMap(item => {
      if (routes.get(item.chartId)?.dimension !== route.dimension) return [item];
      // Legacy deliveries without a dimension used one exclusive selection.
      return route.dimension === "legacy" ? [] : removeTargets(item, to);
    });
    result.push(Object.freeze({ chartId, index, label: route.labels[index], targets: Object.freeze(to) }));
    publish(result);
  }

  function connect(id: string, element: HTMLElement, signal: AbortSignal): LinkController {
    const route = routes.get(id);
    const callbacks = new Set<Listener>();
    const mount = { element, callbacks };
    mounts.set(id, mount);
    failed.delete(id);
    pending.get(id)?.abort();
    pending.set(id, new AbortController());
    const active = () => !signal.aborted && !scope.aborted && mounts.get(id) === mount;
    signal.addEventListener("abort", () => {
      callbacks.clear();
      if (mounts.get(id) !== mount) return;
      mounts.delete(id);
      pending.get(id)?.abort();
      pending.delete(id);
    }, { once: true });
    const choose = reactive && route && route.targets.length > 1;
    return {
      ...(choose && {
        targets: Object.freeze([...route.targets]),
        target: () => targets.get(id),
        setTarget(tableId: string) {
          if (!active() || !route.targets.includes(tableId) || failed.has(tableId) || targets.get(id) === tableId) return;
          targets.set(id, tableId);
          const selected = current.find(item => item.chartId === id);
          if (selected) apply(id, selected.index, route, [tableId], false);
        },
      }),
      select(chartId, index, targetId) {
        if (!active() || !route || id !== chartId || !Number.isSafeInteger(index) ||
            index < 0 || index >= route.labels.length) return;
        const target = targetId ?? targets.get(id);
        if (target !== undefined && (!route.targets.includes(target) || failed.has(target))) return;
        if (choose && !target) return;
        if (target) targets.set(id, target);
        const to = target ? [target] : route.targets.filter(t => !failed.has(t));
        if (to.length) apply(id, index, route, to, true);
      },
      clear(chartId) {
        if (!active()) return;
        publish(current.flatMap(item => {
          if (chartId && chartId !== item.chartId) return [item];
          if (route) return item.chartId === id ? [] : [item];
          return removeTargets(item, [id]);
        }));
      },
      reveal(tableId) {
        if (!active() || !current.some(item => item.chartId === id && item.targets.includes(tableId))) return false;
        const target = mounts.get(tableId)?.element;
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
  }

  return {
    connect,
    fail(id: string) {
      failed.add(id);
      publish(current.flatMap(item => item.chartId === id ? [] : removeTargets(item, [id])));
    },
    filterSignal(id: string, filter: unknown) {
      const refs = Array.isArray(filter) ? filter : [filter];
      const active = forBlock(id, current);
      return active.length && active.length === refs.length && active.every((item, i) =>
        refs[i]?.chartId === item.chartId && refs[i].index === item.index && Object.keys(refs[i]).length === 2)
        ? pending.get(id)?.signal : undefined;
    },
    revision(id: string) {
      if (!instance) return;
      const sequence = (sequences.get(id) ?? 0) + 1;
      sequences.set(id, sequence);
      return { instance, sequence };
    },
  };
}
