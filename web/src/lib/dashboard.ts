import { addMonths, monthEnd, todayIST } from "./format";
import { metric, monthly, rows, tiles, type Tile } from "./overview";
import { supabase } from "./supabase";

export type Payment = {
  id: string;
  name: string;
  amount_minor: number | null;
  cadence: "weekly" | "monthly" | "quarterly" | "yearly";
  next_due_on: string;
};

export type DashboardData = {
  finance: null | {
    tiles: Tile[];
    /** Net revenue per month from the P&L, or cash revenue when the role cannot read the P&L. */
    revenue: { month: string; value: number }[];
    revenueLabel: string;
    uncategorized: number;
    unreconciled: number;
    /** Bills entered as To pay, any date. */
    toPay: number;
    /** Older expenses with a suggested new category to confirm. */
    toMove: number;
    payments: Payment[];
  };
  logistics: null | { tiles: Tile[] };
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function countLines(ws: string, where: (q: any) => any): Promise<number> {
  const { count, error } = await where(supabase().from("transactions").select("id", { count: "exact", head: true }).eq("workspace_id", ws));
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Lines still in an older category, all dates: the MIS line "Older categories (to confirm)". */
async function olderLines(ws: string): Promise<number> {
  const { data, error } = await supabase().rpc("run_metric", {
    p_workspace_id: ws, p_key: "mis_line_totals", p_from: "2000-01-01", p_to: todayIST(), p_channel: null,
  });
  if (error) throw new Error(error.message);
  return Number((data as { line: string; n: number }[]).find((r) => r.line === "opx_to_confirm")?.n ?? 0);
}

async function upcomingPayments(ws: string): Promise<Payment[]> {
  const { data, error } = await supabase()
    .from("recurring_expenses")
    .select("id, name, amount_minor, cadence, next_due_on")
    .eq("workspace_id", ws)
    .eq("is_active", true)
    .not("next_due_on", "is", null)
    .order("next_due_on")
    .limit(6);
  if (error) throw new Error(error.message);
  return data as Payment[];
}

const PNL_TILES = ["net_revenue", "cm2", "ebitda"];

/** The MIS headline lines for a month (metric "mis"). */
async function pnlLines(ws: string, month: string) {
  const r = await rows(ws, "mis", month);
  return Object.fromEntries(r.map((x) => [String(x.key), Number(x.value ?? 0)]));
}

/** The MIS headline figures, same definitions as the MIS page. */
async function pnlTiles(ws: string, month: string): Promise<Tile[]> {
  const [now, then] = await Promise.all([pnlLines(ws, month), pnlLines(ws, addMonths(month, -1))]);
  return PNL_TILES.map((key) => ({ key, value: now[key] ?? 0, previous: then[key] ?? 0 }));
}

async function pnlRevenue(ws: string, month: string) {
  const { data, error } = await supabase().rpc("run_metric", {
    p_workspace_id: ws, p_key: "mis_monthly", p_from: addMonths(month, -5), p_to: monthEnd(month), p_channel: null,
  });
  if (error) throw new Error(error.message);
  return (data as { month: string; key: string; value: number }[])
    .filter((r) => r.key === "net_revenue")
    .map((r) => ({ month: r.month, value: Number(r.value) }));
}

/**
 * The home board: the business at a glance. Headline figures come from the
 * same P&L as Analytics. The P&L needs finance, sales and logistics access;
 * a role with finance access only sees the cash-basis figures instead.
 */
export async function loadDashboard(ws: string, permissions: Set<string>, month: string): Promise<DashboardData> {
  const pnl = ["finance.read", "sales.read", "logistics.read"].every((p) => permissions.has(p));
  const finance = permissions.has("finance.read")
    ? Promise.all([
        pnl
          ? Promise.all([pnlTiles(ws, month), tiles(ws, ["net_cash_flow"], month)]).then(([a, b]) => [...a, ...b])
          : tiles(ws, ["revenue", "expenses_total", "net_profit", "net_cash_flow"], month),
        pnl ? pnlRevenue(ws, month) : monthly(ws, "revenue", addMonths(month, -5), month),
        metric(ws, "uncategorized_count", month),
        metric(ws, "unreconciled_count", month),
        upcomingPayments(ws),
        countLines(ws, (q) => q.eq("payment_status", "to_pay").eq("direction", "out")),
        olderLines(ws),
      ]).then(([t, revenue, uncategorized, unreconciled, payments, toPay, toMove]) => ({
        tiles: t, revenue, revenueLabel: pnl ? "Net revenue" : "Revenue", uncategorized, unreconciled, payments, toPay, toMove,
      }))
    : null;
  const logistics = permissions.has("logistics.read")
    ? tiles(ws, ["rto_rate", "shipping_cost_per_order", "cod_pending"], month).then((t) => ({ tiles: t }))
    : null;
  const [f, l] = await Promise.all([finance, logistics]);
  return { finance: f, logistics: l };
}
