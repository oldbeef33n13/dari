// One instance per verified pair in this opening of the answer. Keep both
// committed charts until every update from an event has passed validation.
type Mode = "day" | "hour" | "auto";
type Bounds = { from: string; to: string };
type Chart = {
  id: string; range: Bounds & { zone: string; actionId: string; limit: number };
  trend: { version: number; peer: string; actionId: string };
  rows: { category: string; value: number | null }[];
};
type Read = (actionId: string, parameters: object, signal: AbortSignal) => Promise<any>;
type Stats = { queries: number; batches: number; rows: number; points: number; elapsedMs: number; reason?: string };
type State = {
  chart: Chart; unit: "day" | "hour"; mode: Mode; linked: boolean; busy: boolean; error?: string; stats?: Stats;
};
type Listener = (state: State) => void;
export type TrendControl = {
  subscribe(fn: Listener): () => void;
  setRange(from: string, to: string): void;
  setMode(mode: Mode): void;
  setWidth(width: number): void;
  setLinked(linked: boolean): void;
  cancel(): void;
};
type Slot = {
  state: State; width: number; listeners: Set<Listener>; pending?: AbortController;
  timer?: ReturnType<typeof setTimeout>; read?: Read; intent?: { mode: Mode; linked: boolean };
};
const same = (a: Bounds, b: Bounds) => a.from === b.from && a.to === b.to;

export function pairTrends(a: Chart, b: Chart, scope: AbortSignal) {
  const valid = (chart: Chart, peer: Chart) => chart.trend?.version === 1 && chart.trend.peer === peer.id &&
    typeof chart.trend.actionId === "string" && !!chart.trend.actionId && !!chart.range?.actionId &&
    /^chart_(?:[1-9]|1[0-6])$/.test(chart.id) && Array.isArray(chart.rows) && !!chart.rows.length;
  if (a.id === b.id || !valid(a, b) || !valid(b, a) || a.trend.actionId === b.trend.actionId ||
      !same(a.range, b.range) || a.range.zone !== b.range.zone || a.range.limit !== b.range.limit) return;
  const slots: Slot[] = [a, b].map(chart => ({
    state: { chart, linked: false, mode: "day", unit: "day", busy: false }, width: 640, listeners: new Set(),
  }));
  const instance = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("");
  let sequence = 0;
  function notify(targets: Slot[]) {
    for (const { listeners, state, intent } of targets) {
      const next = intent ? { ...state, ...intent } : state;
      for (const fn of listeners) fn(next);
    }
  }
  function cancel(targets: Slot[], message?: string) {
    const active = new Set(targets.map(slot => slot.pending).filter(Boolean));
    if (!active.size) return;
    const affected = slots.filter(slot => slot.pending && active.has(slot.pending));
    for (const slot of affected) {
      slot.pending!.abort();
      slot.pending = undefined;
      slot.intent = undefined;
      slot.state = { ...slot.state, busy: false, error: message, stats: undefined };
    }
    notify(affected);
  }
  scope.addEventListener("abort", () => {
    for (const slot of slots) {
      clearTimeout(slot.timer);
      slot.listeners.clear();
      slot.read = undefined;
    }
    cancel(slots);
  }, { once: true });

  async function load(owner: Slot, targets: Slot[], dates: Bounds, mode = owner.state.mode, linking = false) {
    if (scope.aborted || !owner.read) return;
    cancel(targets);
    const request = new AbortController();
    const items = targets.map(slot => ({
      id: slot.state.chart.id, mode: slot === owner ? mode : slot.state.mode, width: slot.width,
    }));
    for (const slot of targets) {
      clearTimeout(slot.timer);
      slot.pending = request;
      slot.intent = { mode: slot === owner ? mode : slot.state.mode, linked: linking || slot.state.linked };
      slot.state = { ...slot.state, busy: true, error: undefined };
    }
    notify(targets);
    const timer = setTimeout(() => cancel(targets, "查询超时，已保留上次结果。"), 20000);
    try {
      const response = await owner.read(owner.state.chart.trend.actionId, {
        action: "trend", from: dates.from, to: dates.to, items, revision: { instance, sequence: ++sequence },
      }, request.signal);
      if (request.signal.aborted) return;
      const { stats, updates, error } = response;
      if (typeof error === "string") {
        for (const slot of targets) slot.state = { ...slot.state, error, stats };
        return;
      }
      if (!Array.isArray(updates) || updates.length !== items.length || !stats) throw Error();
      const states = targets.map((slot, i): State => {
        const { chart, unit, reason } = updates[i];
        const previous = slot.state.chart;
        if (chart?.id !== previous.id || !chart.range || !same(chart.range, dates) ||
            chart.range.actionId !== previous.range.actionId || chart.range.zone !== previous.range.zone ||
            !["day", "hour"].includes(unit) || (items[i].mode !== "auto" && items[i].mode !== unit) ||
            !Array.isArray(chart.rows) || !chart.rows.length || chart.rows.length > 500 ||
            (unit === "hour" && (chart.drill || chart.drills))) throw Error();
        return { chart: { ...chart, trend: previous.trend }, unit, linked: linking || slot.state.linked,
          mode: items[i].mode, busy: false, stats: { ...stats, reason } };
      });
      targets.forEach((slot, i) => { slot.state = states[i]; });
    } catch {
      if (request.signal.aborted) return;
      for (const slot of targets) slot.state = { ...slot.state, stats: undefined, error: "查询失败，已保留上次结果。请缩短日期范围或刷新后重试。" };
    } finally {
      clearTimeout(timer);
      if (!request.signal.aborted) {
        for (const slot of targets) {
          slot.pending = undefined;
          slot.intent = undefined;
          slot.state = { ...slot.state, busy: false };
        }
        notify(targets);
      }
    }
  }

  return (id: string, read: Read, lifetime: AbortSignal): TrendControl => {
    const slot = slots[id === a.id ? 0 : 1], peer = slots[1 - slots.indexOf(slot)];
    slot.read = read;
    lifetime.addEventListener("abort", () => {
      if (slot.read !== read) return;
      slot.read = undefined;
      clearTimeout(slot.timer);
      cancel([slot]);
    }, { once: true });
    const range = () => slot.state.chart.range;
    return {
      subscribe(fn) {
        slot.listeners.add(fn);
        fn(slot.state);
        return () => { slot.listeners.delete(fn); };
      },
      setRange(from, to) {
        const dates = { from, to };
        if (from > to || (same(range(), dates) && !slot.pending && !slot.state.error)) return;
        void load(slot, slot.state.linked ? [slot, peer] : [slot], dates);
      },
      setMode(mode) {
        if (!["day", "hour", "auto"].includes(mode) || (mode === slot.state.mode && !slot.pending && !slot.state.error)) return;
        void load(slot, [slot], range(), mode);
      },
      setLinked(linked) {
        cancel(slots);
        if (linked && !same(range(), peer.state.chart.range)) {
          void load(slot, [slot, peer], range(), slot.state.mode, true);
          return;
        }
        for (const item of slots) item.state = { ...item.state, linked, error: undefined };
        notify(slots);
      },
      setWidth(width) {
        if (!Number.isFinite(width)) return;
        slot.width = Math.max(160, Math.min(4096, Math.floor(width)));
        clearTimeout(slot.timer);
        if (slot.state.mode !== "auto" || slot.pending) return;
        slot.timer = setTimeout(() => {
          // Suppress layout noise. The host makes the final bucket decision.
          const hours = (Date.parse(range().to) - Date.parse(range().from)) / 3600000 + 24;
          const unit = hours <= Math.min(500, Math.floor(slot.width / 4)) ? "hour" : "day";
          if (!slot.pending && slot.state.mode === "auto" && slot.state.unit !== unit) void load(slot, [slot], range());
        }, 220);
      },
      cancel() { cancel([slot], "已取消查询，保留上次结果。"); },
    };
  };
}
