// Loads the Analytics page. Every figure is computed in the database by a
// metric definition (run_metric); this file only asks and reshapes. Each card
// loads on its own, so one refused or failed figure never blanks the page.
import { comparisonRange, trendRange, wholeMonths, type Channel, type Compare, type Filters, type Range, resolveRange } from "./period";
import { supabase } from "./supabase";

export type Pnl = Record<string, number>;
export type Settled<T> = { data?: T; error?: string };
export type MonthPnl = { month: string; lines: Pnl };
export type CategoryRow = { category_id: string; label: string; value: number };
export type PlatformRow = { platform: "meta" | "google" | "other"; spend: number; revenue: number; new_customers: number; roas: number; cac: number };
export type CourierRow = { courier: string; shipments: number; rto_rate: number; cost_per_shipment: number; cod_pending: number };
export type CashMonth = { month: string; cash_in: number; cash_out: number; value: number };
export type Pair<T> = { now: T; then: T | null };

export type AnalyticsData = {
  range: Range;
  comp: Range | null;
  trend: Range;
  compTrend: Range | null;
  channel: Channel;
  pnl: Settled<Pair<Pnl>> | null;
  monthly: Settled<Pair<MonthPnl[]>> | null;
  channels: Settled<{ id: Exclude<Channel, "all">; now: Pnl; then: Pnl | null }[]> | null;
  costs: Settled<Pair<CategoryRow[]>> | null;
  marketing: Settled<Pair<PlatformRow[]>> | null;
  checkout: Settled<Pair<{ recovery_rate: number; abandoned_checkout_value: number }>> | null;
  couriers: Settled<Pair<CourierRow[]>> | null;
  cash: Settled<CashMonth[]> | null;
};

async function run<T = Record<string, unknown>>(ws: string, key: string, r: Range, channel?: Channel): Promise<T[]> {
  const { data, error } = await supabase().rpc("run_metric", {
    p_workspace_id: ws, p_key: key, p_from: r.from, p_to: r.to, p_channel: channel && channel !== "all" ? channel : null,
  });
  if (error) throw new Error(error.message);
  return data as T[];
}

const num = (v: unknown) => Number(v ?? 0);

async function pnl(ws: string, r: Range, channel: Channel): Promise<Pnl> {
  const rows = await run<{ key: string; value: unknown }>(ws, "pnl", r, channel);
  return Object.fromEntries(rows.map((x) => [x.key, num(x.value)]));
}

async function pnlMonthly(ws: string, r: Range, channel: Channel): Promise<MonthPnl[]> {
  const rows = await run<{ month: string; key: string; value: unknown }>(ws, "pnl_monthly", r, channel);
  const byMonth = new Map<string, Pnl>();
  for (const x of rows) {
    if (!byMonth.has(x.month)) byMonth.set(x.month, {});
    byMonth.get(x.month)![x.key] = num(x.value);
  }
  return [...byMonth.entries()].map(([month, lines]) => ({ month, lines }));
}

const noOrders = (p: Pnl) => (p.gmv ?? 0) === 0 && (p.orders ?? 0) === 0;
/** No figure at all: no orders and no costs (hand-entered costs count). */
const noFigures = (p: Pnl) => Object.values(p).every((v) => v === 0);

async function settle<T>(p: Promise<T>): Promise<Settled<T>> {
  try {
    return { data: await p };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/**
 * The period and its comparison. A comparison period with no data at all
 * comes back as null, so cards say there is nothing to compare with instead
 * of showing every figure as "new".
 */
async function pair<T>(load: (r: Range) => Promise<T>, r: Range, comp: Range | null, empty?: (t: T) => boolean): Promise<Pair<T>> {
  const [now, then] = await Promise.all([load(r), comp ? load(comp) : null]);
  return { now, then: then !== null && empty?.(then) ? null : then };
}

/**
 * Comparison bars in the trend charts, month by month. Last year always lines
 * up. "Previous period" does only for a range of two or more whole months: for
 * a single month the previous month is already the bar beside it, and a
 * mid-month range shifted by days does not fall on month boundaries.
 */
function comparisonTrend(range: Range, trend: Range, compare: Compare): Range | null {
  if (compare === "none") return null;
  if (compare === "prev" && (wholeMonths(range) ?? 0) < 2) return null;
  return comparisonRange(trend, compare);
}

export async function loadAnalytics(ws: string, permissions: Set<string>, f: Filters): Promise<AnalyticsData> {
  const range = resolveRange(f);
  const comp = comparisonRange(range, f.compare);
  const trend = trendRange(range);
  const compTrend = comparisonTrend(range, trend, f.compare);
  const can = (...p: string[]) => p.every((x) => permissions.has(x));
  const pnlAllowed = can("finance.read", "sales.read", "logistics.read");
  const ch = f.channel;

  const [pnlR, monthly, channels, costs, marketing, checkout, couriers, cash] = await Promise.all([
    pnlAllowed ? settle(pair((r) => pnl(ws, r, ch), range, comp)) : null,
    pnlAllowed ? settle(Promise.all([pnlMonthly(ws, trend, ch), compTrend ? pnlMonthly(ws, compTrend, ch) : null])
      .then(([now, then]) => ({ now, then: then && then.every((m) => noFigures(m.lines)) ? null : then }))) : null,
    pnlAllowed && ch === "all"
      ? settle(Promise.all((["shopify", "amazon", "b2b", "offline"] as const).map(async (id) => {
          const p = await pair((r) => pnl(ws, r, id), range, comp, noOrders);
          return { id, ...p };
        })))
      : null,
    can("finance.read")
      ? settle(pair(async (r) => (await run(ws, "expenses_by_category", r)).map((c) => ({
          category_id: String(c.category_id), label: String(c.label), value: num(c.value),
        })), range, comp, (rows) => rows.length === 0))
      : null,
    can("marketing.read")
      ? settle(pair(async (r) => (await run(ws, "marketing_by_platform", r)).map((p) => ({
          platform: p.platform as PlatformRow["platform"], spend: num(p.spend), revenue: num(p.revenue),
          new_customers: num(p.new_customers), roas: num(p.roas), cac: num(p.cac),
        })), range, comp, (rows) => rows.every((p) => p.spend === 0 && p.revenue === 0)))
      : null,
    can("sales.read")
      ? settle(pair(async (r) => {
          const [rec, ab] = await Promise.all([run(ws, "recovery_rate", r), run(ws, "abandoned_checkout_value", r)]);
          return { recovery_rate: num(rec[0]?.value), abandoned_checkout_value: num(ab[0]?.value) };
        }, range, comp, (c) => c.recovery_rate === 0 && c.abandoned_checkout_value === 0))
      : null,
    can("logistics.read")
      ? settle(pair(async (r) => (await run(ws, "courier_performance", r)).map((c) => ({
          courier: String(c.courier), shipments: num(c.shipments), rto_rate: num(c.rto_rate),
          cost_per_shipment: num(c.cost_per_shipment), cod_pending: num(c.cod_pending),
        })), range, comp, (rows) => rows.length === 0))
      : null,
    can("finance.read")
      ? settle(run(ws, "cash_monthly", trend).then((rows) => rows.map((m) => ({
          month: String(m.month), cash_in: num(m.cash_in), cash_out: num(m.cash_out), value: num(m.value),
        }))))
      : null,
  ]);
  return { range, comp, trend, compTrend, channel: ch, pnl: pnlR, monthly, channels, costs, marketing, checkout, couriers, cash };
}
