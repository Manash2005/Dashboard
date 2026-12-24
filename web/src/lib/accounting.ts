// Loads the Accounting page: the company's own expenses, money out that is not
// a cost, bills still to pay, what was spent on stock, and cash by month.
// Totals come from the database's metrics (mis_breakdown, mis_line_totals,
// money_out, stock_monthly, cash_monthly).
import type { BreakdownRow, Settled } from "./mis";
import { type Range, trendRange } from "./period";
import { supabase } from "./supabase";

export type ToPay = {
  id: string; occurred_on: string; amount_minor: number; description: string | null;
  categories: { name: string } | null; vendors: { name: string } | null;
};
export type MoneyOutRow = { line: string; money_out: number; money_in: number; n: number };
/** acc_gst rows. key: collected (one per GST type and rate), not_split, collected_total, gst_paid, payable_estimate. */
export type GstRow = { sort: number; key: string; tax_type: string | null; rate: number | null; value: number; n: number };
export type MonthValue = { month: string; value: number; n: number };
export type CashMonth = { month: string; cash_in: number; cash_out: number; value: number };
export type PurchaseRow = {
  id: string; purchased_on: string; supplier: string | null; invoice_no: string | null;
  invoice_total_minor: number; gst_minor: number; gst_claimed: boolean;
  transactions: { payment_status: string } | null;
};

export type AccountingData = {
  range: Range;
  /** Six months ending with the selected one, for the month charts. */
  trend: Range;
  expenses: Settled<BreakdownRow[]>;
  lineTotals: Settled<{ line: string; value: number; n: number }[]>;
  moneyOut: Settled<MoneyOutRow[]>;
  toPay: Settled<ToPay[]>;
  stockMonthly: Settled<MonthValue[]>;
  purchases: Settled<PurchaseRow[]>;
  cash: Settled<CashMonth[]>;
  gst: Settled<GstRow[]>;
};

async function run<T>(ws: string, key: string, r: Range): Promise<T[]> {
  const { data, error } = await supabase().rpc("run_metric", { p_workspace_id: ws, p_key: key, p_from: r.from, p_to: r.to, p_channel: null });
  if (error) throw new Error(error.message);
  return data as T[];
}
async function settle<T>(p: Promise<T>): Promise<Settled<T>> {
  try { return { data: await p }; } catch (e) { return { error: (e as Error).message }; }
}

export async function loadAccounting(ws: string, range: Range): Promise<AccountingData> {
  const db = supabase();
  const trend = trendRange(range);
  const [expenses, lineTotals, moneyOut, toPay, stockMonthly, purchases, cash, gst] = await Promise.all([
    settle(run<BreakdownRow>(ws, "mis_breakdown", range).then((rows) => rows.map((r) => ({ ...r, value: Number(r.value), n: Number(r.n) })))),
    settle(run<{ line: string; value: unknown; n: unknown }>(ws, "mis_line_totals", range)
      .then((rows) => rows.map((r) => ({ line: r.line, value: Number(r.value), n: Number(r.n) })))),
    settle(run<MoneyOutRow>(ws, "money_out", range).then((rows) => rows.map((r) => ({
      line: r.line, money_out: Number(r.money_out), money_in: Number(r.money_in), n: Number(r.n),
    })))),
    // every bill still to pay, whatever its date
    settle((async () => {
      const { data, error } = await db.from("transactions")
        .select("id, occurred_on, amount_minor, description, categories(name), vendors(name)")
        .eq("workspace_id", ws).eq("payment_status", "to_pay").eq("direction", "out")
        .order("occurred_on").limit(200);
      if (error) throw new Error(error.message);
      return data as unknown as ToPay[];
    })()),
    settle(run<{ month: string; value: unknown; n: unknown }>(ws, "stock_monthly", trend)
      .then((rows) => rows.map((r) => ({ month: r.month, value: Number(r.value), n: Number(r.n) })))),
    // the invoices of the selected month, for the table view
    settle((async () => {
      const { data, error } = await db.from("stock_purchases")
        .select("id, purchased_on, supplier, invoice_no, invoice_total_minor, gst_minor, gst_claimed, transactions!stock_purchases_workspace_id_transaction_id_fkey(payment_status)")
        .eq("workspace_id", ws).gte("purchased_on", range.from).lte("purchased_on", range.to)
        .order("purchased_on", { ascending: false }).limit(100);
      if (error) throw new Error(error.message);
      return data as unknown as PurchaseRow[];
    })()),
    settle(run<Record<string, unknown>>(ws, "cash_monthly", trend).then((rows) => rows.map((r) => ({
      month: String(r.month), cash_in: Number(r.cash_in), cash_out: Number(r.cash_out), value: Number(r.value),
    })))),
    settle(run<Record<string, unknown>>(ws, "acc_gst", range).then((rows) => rows.map((r) => ({
      sort: Number(r.sort), key: String(r.key), tax_type: r.tax_type == null ? null : String(r.tax_type),
      rate: r.rate == null ? null : Number(r.rate), value: Number(r.value), n: Number(r.n),
    })))),
  ]);
  return { range, trend, expenses, lineTotals, moneyOut, toPay, stockMonthly, purchases, cash, gst };
}
