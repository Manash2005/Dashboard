"use client";

// Accounting: where the company's money went outside the orders. Each card is
// a chart first (the shared kit in viz.tsx, as on the Dashboard), with its
// figures one click away under "Show table": Operating Expenses by option and
// sub-category, other money out (stock, assets, GST, drawings, loans, tax),
// money spent on stock, net cash flow by month, and bills still to pay.
import { ChevronDown, Plus } from "lucide-react";
import Link from "next/link";
import { motion } from "motion/react";
import { Fragment, useState } from "react";
import { ACCOUNT_GROUPS, optionByKey } from "@/lib/accounts";
import type { AccountingData, ToPay } from "@/lib/accounting";
import { dayLabel, money, moneyExact, moneyShort, monthLabel } from "@/lib/format";
import { rangeLabel } from "@/lib/period";
import { Card, cardV } from "./kit";
import { InfoButton } from "./MisView";
import { ChartCard, DataTable, HBars, MonthBars } from "./viz";

const OPEX = ACCOUNT_GROUPS.find((g) => g.key === "g_opex")!;
const OUTSIDE = ["stock_purchase", "asset_purchase", "mm_gst_paid", "mm_courier_wallet", "mm_drawings", "mm_loan_repayment", "mm_income_tax", "mm_capital_in"];

function Failed({ title, error }: { title: string; error: string }) {
  return (
    <motion.section variants={cardV} className="card">
      <h2 className="section-title">{title}</h2>
      <p className="mt-2 text-sm text-loss">Could not load: {error}</p>
    </motion.section>
  );
}

const Empty = ({ children }: { children: React.ReactNode }) => <p className="mt-4 text-sm text-fg3">{children}</p>;

function CompanyExpenses({ data }: { data: AccountingData }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (data.expenses.error || data.lineTotals.error) return <Failed title="Company expenses" error={(data.expenses.error ?? data.lineTotals.error)!} />;
  const rows = data.expenses.data ?? [];
  const lines = [...OPEX.options.map((o) => ({ key: o.key, label: o.label })), { key: "opx_to_confirm", label: "Older categories (to confirm)" }];
  const totals = lines.map((l) => {
    const t = data.lineTotals.data?.find((x) => x.line === l.key);
    return { ...l, value: t?.value ?? 0, n: t?.n ?? 0, subs: rows.filter((r) => r.line === l.key) };
  });
  const spent = totals.filter((l) => l.subs.length > 0).sort((a, b) => b.value - a.value);
  const month = data.range.from.slice(0, 8) + "01";

  const tableView = (
    <table className="mt-4 w-full text-sm tabular-nums">
      <thead><tr className="text-left text-fg3"><th className="py-2 pr-3 font-medium">Option</th><th className="py-2 text-right font-medium">Amount</th></tr></thead>
      <tbody>
        {totals.map((l) => {
          if (l.key === "opx_to_confirm" && l.subs.length === 0) return null;
          const isOpen = open.has(l.key);
          return (
            <Fragment key={l.key}>
              <tr className="border-t border-line">
                <td className="py-2 pr-3">
                  <button type="button" disabled={!l.subs.length} aria-expanded={isOpen}
                    onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(l.key)) n.delete(l.key); else n.add(l.key); return n; })}
                    className="flex cursor-pointer items-center gap-1 font-medium disabled:cursor-default">
                    <ChevronDown className={`h-3.5 w-3.5 transition-transform ${isOpen ? "" : "-rotate-90"} ${l.subs.length ? "" : "opacity-0"}`} aria-hidden="true" />
                    {l.label}
                  </button>
                </td>
                <td className="py-2 text-right">{l.subs.length ? moneyExact(l.value) : <span className="text-fg3">No entries</span>}</td>
              </tr>
              {isOpen && l.subs.map((s) => (
                <tr key={s.category_id} className="text-fg2">
                  <td className="py-1.5 pl-6 pr-3">
                    <Link className="underline-offset-2 hover:underline" href={`/transactions?category=${s.category_id}&month=${month}`}>{s.label}</Link>
                    <span className="text-xs text-fg3"> · {s.n} {s.n === 1 ? "entry" : "entries"}</span>
                  </td>
                  <td className="py-1.5 text-right">{moneyExact(s.value)}</td>
                </tr>
              ))}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <ChartCard title="Company expenses" sub={`Operating Expenses · ${rangeLabel(data.range)}`} tableView={tableView}
      actions={<InfoButton k="opex_total" />}>
      {spent.length === 0 ? <Empty>No company expenses in {rangeLabel(data.range)}.</Empty> : (
        <>
          <HBars format={moneyShort} higherIsBetter={false}
            rows={spent.map((l) => ({
              id: l.key, label: l.label, value: l.value,
              note: l.key === "opx_to_confirm"
                ? <Link href="/transactions?view=move" className="text-attention underline">Move these to the new categories</Link>
                : `${l.n} ${l.n === 1 ? "entry" : "entries"}`,
            }))} />
          <p className="mt-4 text-xs text-fg3">Not tied to any order. To pay bills count here on their bill date.</p>
        </>
      )}
    </ChartCard>
  );
}

function MoneyOut({ data }: { data: AccountingData }) {
  if (data.moneyOut.error) return <Failed title="Other money out" error={data.moneyOut.error} />;
  const rows = data.moneyOut.data ?? [];
  const out = OUTSIDE.filter((k) => !optionByKey(k)!.moneyIn)
    .map((k) => ({ k, r: rows.find((x) => x.line === k) }))
    .filter(({ r }) => r && r.money_out > 0)
    .sort((a, b) => b.r!.money_out - a.r!.money_out);
  const capital = rows.find((x) => x.line === "mm_capital_in")?.money_in ?? 0;
  const tableView = (
    <table className="mt-4 w-full text-sm tabular-nums">
      <thead><tr className="text-left text-fg3"><th className="py-2 pr-3 font-medium">Option</th><th className="py-2 text-right font-medium">Amount</th></tr></thead>
      <tbody>
        {OUTSIDE.map((k) => {
          const r = rows.find((x) => x.line === k);
          const o = optionByKey(k)!;
          const v = o.moneyIn ? r?.money_in ?? 0 : r?.money_out ?? 0;
          return (
            <tr key={k} className="border-t border-line">
              <td className="py-2 pr-3">{o.label}{o.moneyIn && <span className="text-xs text-fg3"> · money in</span>}</td>
              <td className={`py-2 text-right ${o.moneyIn && v ? "text-gain" : ""}`}>
                {r ? `${o.moneyIn ? "+" : ""}${moneyExact(v)}` : <span className="text-fg3">No entries</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
  return (
    <ChartCard title="Other money out" sub={`Paid in ${rangeLabel(data.range)} · not a cost in the MIS`} tableView={tableView}>
      {out.length === 0 ? <Empty>Nothing paid outside the MIS in {rangeLabel(data.range)}.</Empty> : (
        <HBars format={moneyShort} higherIsBetter={false}
          rows={out.map(({ k, r }) => ({ id: k, label: optionByKey(k)!.label, value: r!.money_out, note: `${r!.n} ${r!.n === 1 ? "entry" : "entries"}` }))} />
      )}
      {capital > 0 && <p className="mt-4 text-xs text-fg3">Capital put in (money in): <span className="font-medium text-gain">+{money(capital)}</span></p>}
    </ChartCard>
  );
}

/** GST collected on kept orders by type, GST paid on purchases (input credit) and the payable estimate. */
function Gst({ data }: { data: AccountingData }) {
  if (data.gst.error) return <Failed title="GST" error={data.gst.error} />;
  const rows = data.gst.data ?? [];
  const one = (k: string) => rows.find((r) => r.key === k);
  const types = rows.filter((r) => r.key === "collected");
  const total = one("collected_total"), notSplit = one("not_split"), paid = one("gst_paid"), payable = one("payable_estimate");
  const rate = (r: number | null) => (r == null ? "" : `${(r * 100).toLocaleString("en-IN", { maximumFractionDigits: 3 })}%`);
  const tableView = (
    <table className="mt-4 w-full text-sm tabular-nums">
      <thead><tr className="text-left text-fg3">
        <th className="py-2 pr-3 font-medium">Line</th><th className="py-2 pr-3 text-right font-medium">Orders</th><th className="py-2 text-right font-medium">Amount</th>
      </tr></thead>
      <tbody>
        {types.map((r) => (
          <tr key={`${r.tax_type}-${r.rate}`} className="border-t border-line">
            <td className="py-2 pr-3">{r.tax_type} <span className="text-xs text-fg3">at {rate(r.rate)} (as Shopify lists it)</span></td>
            <td className="py-2 pr-3 text-right">{r.n.toLocaleString("en-IN")}</td><td className="py-2 text-right whitespace-nowrap">{moneyExact(r.value)}</td>
          </tr>
        ))}
        {notSplit && notSplit.value !== 0 && (
          <tr className="border-t border-line text-fg2"><td className="py-2 pr-3">Not split by type (orders not synced since)</td>
            <td className="py-2 pr-3 text-right">{notSplit.n.toLocaleString("en-IN")}</td><td className="py-2 text-right">{moneyExact(notSplit.value)}</td></tr>
        )}
        <tr className="border-t border-line font-semibold"><td className="py-2 pr-3">GST collected</td>
          <td className="py-2 pr-3 text-right">{(total?.n ?? 0).toLocaleString("en-IN")}</td><td className="py-2 text-right">{moneyExact(total?.value ?? 0)}</td></tr>
        <tr className="border-t border-line"><td className="py-2 pr-3">GST paid on purchases (credit)</td>
          <td className="py-2 pr-3 text-right whitespace-nowrap">{(paid?.n ?? 0).toLocaleString("en-IN")} {paid?.n === 1 ? "entry" : "entries"}</td><td className="py-2 text-right whitespace-nowrap">−{moneyExact(paid?.value ?? 0)}</td></tr>
        <tr className="border-t border-line font-semibold"><td className="py-2 pr-3">GST payable (estimate)</td>
          <td /><td className={`py-2 text-right ${(payable?.value ?? 0) < 0 ? "text-gain" : ""}`}>{moneyExact(payable?.value ?? 0)}</td></tr>
      </tbody>
    </table>
  );
  return (
    <ChartCard title="GST" sub={`On orders placed in ${rangeLabel(data.range)} · all channels`} tableView={tableView}>
      {!total || total.value === 0 ? <Empty>No GST collected on orders in {rangeLabel(data.range)}.</Empty> : (
        <>
          <HBars format={moneyShort}
            rows={[...types.map((r) => ({ id: `${r.tax_type}-${r.rate}`, label: r.tax_type ?? "GST", value: r.value,
                note: `${r.n.toLocaleString("en-IN")} order${r.n === 1 ? "" : "s"}` })),
              ...(notSplit && notSplit.value !== 0 ? [{ id: "not_split", label: "Not split by type", value: notSplit.value,
                note: "Orders synced before GST types were read" }] : [])]} />
          <dl className="mt-4 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 border-t border-line pt-3 text-sm tabular-nums">
            <dt>GST collected</dt><dd className="text-right font-semibold">{moneyExact(total.value)}</dd>
            <dt className="text-fg2">Less GST paid on purchases (credit)</dt><dd className="text-right text-fg2">−{moneyExact(paid?.value ?? 0)}</dd>
            <dt className="font-semibold">GST payable (estimate)</dt>
            <dd className={`text-right font-semibold ${(payable?.value ?? 0) < 0 ? "text-gain" : ""}`}>{moneyExact(payable?.value ?? 0)}</dd>
          </dl>
          <p className="mt-3 text-xs text-fg3">
            An estimate, not a filing: GST on kept orders by order date, less GST paid lines by the date paid. Returns and credit notes after
            the month, and GST on costs not entered as GST paid, are not in it.
          </p>
        </>
      )}
    </ChartCard>
  );
}

function StockSpend({ data, canWrite }: { data: AccountingData; canWrite: boolean }) {
  if (data.stockMonthly.error) return <Failed title="Spent on stock" error={data.stockMonthly.error} />;
  const months = data.stockMonthly.data ?? [];
  const invoices = data.purchases.data ?? [];
  const selected = data.range.from.slice(0, 8) + "01";
  const tableView = (
    <>
      <DataTable table={{ columns: ["Month", "Paid for stock", "Lines"], rows: months.map((m) => [monthLabel(m.month), moneyExact(m.value), String(m.n)]) }} />
      <h3 className="mt-5 text-sm font-medium text-fg2">Invoices dated in {rangeLabel(data.range)}</h3>
      {data.purchases.error ? <p className="mt-2 text-sm text-loss">Could not load the invoices: {data.purchases.error}</p>
        : invoices.length === 0 ? <p className="mt-2 text-sm text-fg3">No stock invoices recorded in {rangeLabel(data.range)}.</p>
        : <DataTable table={{
            columns: ["Supplier", "Date", "Invoice no", "GST", "Status", "Invoice total"],
            rows: invoices.map((p) => [p.supplier ?? "Not named", dayLabel(p.purchased_on), p.invoice_no ?? "—",
              p.gst_minor ? `${moneyExact(p.gst_minor)} ${p.gst_claimed ? "(claimed)" : "(not claimed)"}` : "—",
              p.transactions?.payment_status === "to_pay" ? "To pay" : "Paid", moneyExact(p.invoice_total_minor)]),
          }} />}
    </>
  );
  return (
    <ChartCard title="Spent on stock" sub={`Paid for stock · ${rangeLabel(data.trend)}`} tableView={tableView}
      actions={canWrite ? <Link href="/transactions?add=stock" className="btn-quiet btn-sm"><Plus className="h-4 w-4" aria-hidden="true" /> Record</Link> : undefined}>
      {months.every((m) => m.value === 0) ? <Empty>No stock paid for in {rangeLabel(data.trend)}.</Empty> : (
        <MonthBars key={data.trend.from} data={months.map((m) => ({ month: m.month, value: m.value }))}
          selected={selected} short={moneyShort} full={money} minHeight={170} />
      )}
      <p className="mt-3 text-xs text-fg3">Cash basis: paid invoices by the date paid. GST claimed as credit is under GST paid; unpaid invoices are under To pay.</p>
    </ChartCard>
  );
}

function CashFlow({ data }: { data: AccountingData }) {
  if (data.cash.error) return <Failed title="Net cash flow by month" error={data.cash.error} />;
  const months = data.cash.data ?? [];
  return (
    <ChartCard title="Net cash flow by month" sub={`Money in minus money out · ${rangeLabel(data.trend)}`}
      table={{ columns: ["Month", "Money in", "Money out", "Net"], rows: months.map((m) => [monthLabel(m.month), money(m.cash_in), money(m.cash_out), money(m.value)]) }}>
      <MonthBars key={data.trend.from} data={months.map((m) => ({ month: m.month, value: m.value }))}
        selected={data.range.from.slice(0, 8) + "01"} short={moneyShort} full={money} minHeight={170} />
      <p className="mt-3 text-xs text-fg3">Bank basis: transfers and bills still To pay are left out.</p>
    </ChartCard>
  );
}

function ToPayList({ data, onPay, canWrite }: { data: AccountingData; onPay: (row: ToPay) => void; canWrite: boolean }) {
  const rows = data.toPay.data ?? [];
  return (
    <Card className="p-5 sm:p-6" label="To pay">
      <h2 className="section-title">To pay</h2>
      <p className="mt-1 text-sm text-fg2">Bills entered as To pay, any date. They count in cash once marked paid.</p>
      {data.toPay.error ? <p className="mt-3 text-sm text-loss">Could not load the bills: {data.toPay.error}</p> : rows.length === 0 ? (
        <p className="mt-3 text-sm text-fg3">Nothing to pay.</p>
      ) : (
        <ul className="mt-3 grid gap-2 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--chart-grid)] pt-2 first:border-0 first:pt-0">
              <span className="min-w-0">
                <span className="block truncate">{r.description ?? "No description"}</span>
                <span className="text-xs text-fg3">{dayLabel(r.occurred_on)}{r.categories ? ` · ${r.categories.name}` : ""}{r.vendors ? ` · ${r.vendors.name}` : ""}</span>
              </span>
              <span className="flex items-center gap-3">
                <span className="tabular-nums">{moneyExact(r.amount_minor)}</span>
                {canWrite && <button type="button" className="btn-quiet btn-sm" onClick={() => onPay(r)}>Mark paid</button>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function AccountingView({ data, onPay, canWrite }: { data: AccountingData; onPay: (row: ToPay) => void; canWrite: boolean }) {
  return (
    <motion.div initial="hidden" animate="show" variants={{ show: { transition: { staggerChildren: 0.04 } } }} className="grid gap-3 sm:gap-4 lg:grid-cols-2">
      <CompanyExpenses data={data} />
      <div className="grid content-start gap-3 sm:gap-4">
        <MoneyOut data={data} />
        <ToPayList data={data} onPay={onPay} canWrite={canWrite} />
      </div>
      <StockSpend data={data} canWrite={canWrite} />
      <CashFlow data={data} />
      <Gst data={data} />
    </motion.div>
  );
}
