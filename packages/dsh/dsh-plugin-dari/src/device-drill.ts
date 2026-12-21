import type { createDariTools, PluginContext, SessionLike, ToolExec } from '@local/dari-model';
import { validPageRevision, validTableOptions, validTrendRequest } from '@local/dari-model';

type Drill = ReturnType<typeof createDariTools>['drill'];
type View = ReturnType<typeof createDariTools>['view'];
type Selection = Parameters<Drill>[0];
type Session = SessionLike & { id: string };

// The DSH Connection owns authentication, Origin checks and the owner-only gate
// for exact routes. Its registration is disposed with this Agent's Cordis scope.
interface Connection {
  fetch: {
    register(route: {
      path: string;
      methods: ['POST'];
      requestBody: 'buffered';
      fetch(request: Request): Promise<Response>;
    }): () => Promise<void>;
  };
}

function identified(session: SessionLike | undefined): session is Session {
  const id = session?.id;
  return typeof id === 'string' && /^[\w$.-]{1,256}$/.test(id) && id !== '.' && id !== '..';
}

function isLive(ctx: PluginContext, session: Session): boolean {
  const sessions = ctx.get('sessions') as { get(id: string): unknown } | undefined;
  const workspaces = ctx.get('workspaceRegistry') as { archivedSessionIds: readonly string[] } | undefined;
  return sessions?.get(session.id) === session && workspaces?.archivedSessionIds.includes(session.id) === false;
}

function isSelection(value: unknown, session: Session): value is Selection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Partial<Selection>;
  const id = (s: unknown) => typeof s === 'string' && s.length > 0 && s.length <= 256;
  return Object.keys(v).length === 6 && v.version === 1 && v.sessionId === session.id &&
    id(v.deliveryId) && id(v.actionId) && typeof v.chartId === 'string' && /^chart_[1-9]\d*$/.test(v.chartId) &&
    typeof v.row === 'number' && Number.isSafeInteger(v.row) && v.row >= 0;
}

function isView(value: unknown, session: Session): value is Parameters<View>[0] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const count = Object.keys(v).length;
  if (v.version !== 1 || v.sessionId !== session.id || typeof v.chartId !== 'string' ||
      ![v.deliveryId, v.actionId].every(id => typeof id === 'string' && id.length && id.length <= 256)) return false;
  if (v.action === 'page') {
    if (!/^table_[1-9]\d*$/.test(v.chartId) || typeof v.page !== 'number' ||
        !Number.isSafeInteger(v.page) || v.page < 0) return false;
    const search = Object.hasOwn(v, 'search');
    const filter = Object.hasOwn(v, 'filter');
    const options = Object.fromEntries(Object.entries(v).filter(([key]) =>
      !['action','page','filter','search','version','sessionId','deliveryId','actionId','chartId','revision'].includes(key)));
    if (!validTableOptions(options)) return false;
    if (Object.hasOwn(v, 'revision') && (!validPageRevision(v.revision) || options.facet || options.exportOnly)) return false;
    if (search && (typeof v.search !== 'string' || !v.search || v.search.length > 128 ||
        v.search !== v.search.trim() || /[\p{Cc}\u2028\u2029]/u.test(v.search))) return false;
    if (!filter) return true;
    const values = Array.isArray(v.filter) ? v.filter : [v.filter];
    return values.length > 0 && values.length <= 16 && new Set(values.map(f => f?.chartId)).size === values.length &&
      values.every(f => !!f && typeof f === 'object' && !Array.isArray(f) && Object.keys(f).length === 2 &&
      typeof f.chartId === 'string' && /^chart_(?:[1-9]|1[0-6])$/.test(f.chartId) &&
      typeof f.index === 'number' && Number.isSafeInteger(f.index) && f.index >= 0 && f.index < 110);
  }
  if (v.action === 'profile' && /^table_(?:[1-9]|1[0-6])$/.test(v.chartId)) return count === 6;
  if (!/^chart_[1-9]\d*$/.test(v.chartId)) return false;
  if (v.action === 'profile' || v.action === 'children') return count === 6;
  if (v.action === 'trend') return validTrendRequest(v);
  return v.action === 'view' && count === 8 &&
    [v.from, v.to].every(day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day));
}

const headers = { 'Cache-Control': 'no-store' };
const unavailable = (status: number) => Response.json({ error: 'Device drill unavailable' }, { status, headers });

/** Lazily expose a point selection only for the exact Session that delivered it. */
export function createDrillRoute(ctx: PluginContext, drill: Drill, view?: View): (exec: ToolExec) => boolean {
  const registered = new WeakSet<Session>();
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort());
  return exec => {
    const session = exec.agent?.session;
    if (lifetime.signal.aborted || !identified(session)) return false;
    try {
      if (!isLive(ctx, session)) return false;
      const connection = ctx.get('connection') as Connection | undefined;
      if (!connection) return false;
      if (registered.has(session)) return true;
      connection.fetch.register({
        path: '/api/dari/drill/' + session.id,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
          const site = request.headers.get('sec-fetch-site');
          if (request.method !== 'POST' || (site !== null && site !== 'same-origin') ||
              request.headers.get('x-dari-action') !== 'drill' ||
              request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
            return unavailable(403);
          }
          const signal = AbortSignal.any([lifetime.signal, request.signal]);
          try {
            const body = await request.text();
            if (body.length > 32768) return unavailable(413);
            let selection: unknown;
            try { selection = JSON.parse(body); } catch { return unavailable(400); }
            if (view && isView(selection, session)) {
              if (signal.aborted || !isLive(ctx, session)) return unavailable(409);
              const result = await view(selection, session, signal);
              if (signal.aborted || !isLive(ctx, session)) return unavailable(409);
              return Response.json(result, { headers });
            }
            if (!isSelection(selection, session)) return unavailable(400);
            if (signal.aborted || !isLive(ctx, session)) return unavailable(409);
            const page = await drill(selection, session, signal);
            if (signal.aborted || !isLive(ctx, session)) return unavailable(409);
            const rows = 'sites' in page ? { sites: page.sites } : { devices: page.devices };
            const { page: index, nextId, previousId } = page;
            return Response.json({ ...rows, truncated: page.truncated, page: index, nextId, previousId }, { headers });
          } catch {
            // No query, model, path or database error details cross the wire.
            return unavailable(409);
          }
        },
      });
      registered.add(session);
      return true;
    } catch {
      // Optional transport: an unavailable route must not suppress the Answer.
      return false;
    }
  };
}
