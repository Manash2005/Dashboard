// Loads the MIS page. Every figure comes from the "mis" metrics in the database
// (private.mis): nothing is added up here.
import { type Channel, type Filters, type Range, comparisonRange, resolveRange, trendRange } from "./period";
import { supabase } from "./supabase";

export type Line = { value: number | null; n: number };
export type MisLines = Record<string, Line>;
export type BreakdownRow = { line: string; category_id: string; label: string; value: number; n: number };
export type EventRow = { event: string; value: number; n: number };
export type SourceRow = { id: string; kind: string; display_name: string; status: string; last_synced_at: string | null };
export type Settled<T> = { data?: T; error?: string };

export type MisData = {
  range: Range;
  comp: Range | null;
  channel: Channel;
  now: Settled<MisLines>;
  then: MisLines | null;
  channels: Settled<{ id: Exclude<Channel, "all">; lines: MisLines }[]> | null;
  monthly: Settled<{ month: string; net_revenue: number | null; ebitda: number | null; cm2: number | null }[]>;
  breakdown: Settled<BreakdownRow[]>;
  events: Settled<EventRow[]>;
  sources: Settled<SourceRow[]>;
  /** Why order figures are not available (no store connected, or never synced); null when they are. */
  noSales: string | null;
};

async function run<T>(ws: string, key: string, r: Range, channel?: Channel): Promise<T[]> {
  const { data, error } = await supabase().rpc("run_metric", {
    p_workspace_id: ws, p_key: key, p_from: r.from, p_to: r.to, p_channel: channel && channel !== "all" ? channel : null,
  });
  if (error) throw new Error(error.message);
  return data as T[];
}

const toNum = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function misLines(ws: string, r: Range, channel: Channel): Promise<MisLines> {
  const rows = await run<{ key: string; value: unknown; n: unknown }>(ws, "mis", r, channel);
  return Object.fromEntries(rows.map((x) => [x.key, { value: toNum(x.value), n: Number(x.n ?? 0) }]));
}

async function settle<T>(p: Promise<T>): Promise<Settled<T>> {
  try { return { data: await p }; } catch (e) { return { error: (e as Error).message }; }
}

/** No orders and no costs at all: nothing to compare against. */
export const misEmpty = (l: MisLines | null | undefined) =>
  !l || Object.values(l).every((x) => !x.n && !x.value);

export const MIS_CHANNELS = ["shopify", "offline", "b2b", "amazon"] as const;

export async function loadMis(ws: string, f: Filters): Promise<MisData> {
  const range = resolveRange(f);
  const comp = comparisonRange(range, f.compare);
  const trend = trendRange(range);
  const ch = f.channel;
  const [now, then, channels, monthly, breakdown, events, sources] = await Promise.all([
    settle(misLines(ws, range, ch)),
    comp ? misLines(ws, comp, ch).catch(() => null) : null,
    ch === "all" ? settle(Promise.all(MIS_CHANNELS.map(async (id) => ({ id, lines: await misLines(ws, range, id) })))) : null,
    settle(run<{ month: string; key: string; value: unknown }>(ws, "mis_monthly", trend, ch).then((rows) => {
      const by = new Map<string, { month: string; net_revenue: number | null; ebitda: number | null; cm2: number | null }>();
      for (const r of rows) {
        const m = by.get(r.month) ?? { month: r.month, net_revenue: null, ebitda: null, cm2: null };
        if (r.key === "net_revenue") m.net_revenue = toNum(r.value);
        if (r.key === "ebitda") m.ebitda = toNum(r.value);
        if (r.key === "cm2") m.cm2 = toNum(r.value);
        by.set(r.month, m);
      }
      return [...by.values()];
    })),
    settle(run<BreakdownRow>(ws, "mis_breakdown", range, ch).then((rows) => rows.map((r) => ({ ...r, value: Number(r.value), n: Number(r.n) })))),
    settle(run<EventRow>(ws, "mis_events", range).then((rows) => rows.map((r) => ({ ...r, value: Number(r.value), n: Number(r.n) })))),
    settle((async () => {
      const { data, error } = await supabase().from("sources").select("id, kind, display_name, status, last_synced_at").eq("workspace_id", ws).order("kind");
      if (error) throw new Error(error.message);
      return data as SourceRow[];
    })()),
  ]);
  // Orders exist, or a store has synced: a zero is a real zero. Otherwise sales are unknown, not zero.
  const anyOrders = (now.data?.orders_placed?.n ?? 0) > 0 || (then?.orders_placed?.n ?? 0) > 0;
  const stores = (sources.data ?? []).filter((s) => s.kind === "shopify");
  const synced = stores.some((s) => s.last_synced_at);
  const noSales = anyOrders || synced || sources.error ? null
    : stores.length ? "Shopify has not synced yet" : "Connect Shopify to see sales";
  return { range, comp, channel: ch, now, then: then && !misEmpty(then) ? then : null, channels, monthly, breakdown, events, sources, noSales };
}
