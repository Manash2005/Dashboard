"use client";

// MIS: is the business profitable at the operating level? Net revenue down to
// EBITDA, in the account structure the founder files expenses under. Every
// number is the database's (private.mis); every line has an info button that
// says what it means, how it is worked out and where it comes from.
import { ChevronDown, Info } from "lucide-react";
import { motion } from "motion/react";
import { Fragment, useId, useState } from "react";
import { ACCOUNT_GROUPS } from "@/lib/accounts";
import { dayLabel, money, moneyExact, moneyShort, monthLabel, percent } from "@/lib/format";
import { type Line, type MisData, type MisLines, type OrderRow, misEmpty } from "@/lib/mis";
import { CONNECTOR_PENDING, MIS_INFO } from "@/lib/misInfo";
import { CHANNELS, compareLabel, rangeLabel } from "@/lib/period";
import { Card, cardV } from "./kit";
import { StatTile } from "./StatTile";
import { MisInsights } from "./MisInsights";
import { ChartCard, Delta, HBars, MonthBars } from "./viz";

const CHANNEL_NAME = Object.fromEntries(CHANNELS.map((c) => [c.id, c.label])) as Record<string, string>;
const SOURCE_NAME: Record<string, string> = {
  shopify: "Shopify", razorpay: "Razorpay", velocity: "Velocity", delhivery: "Delhivery", shadowfax: "Shadowfax",
  meta_ads: "Meta Ads", google_ads: "Google Ads", bank_csv: "Bank statement", workbook: "Workbook",
};

/** The (i) button: opens the line's meaning, formula and source. */
export function InfoButton({ k }: { k: string }) {
  const id = useId();
  const info = MIS_INFO[k];
  if (!info) return null;
  return (
    <>
      <button type="button" popoverTarget={id} aria-label={`About ${info.name}`}
        className="inline-grid h-6 w-6 flex-none cursor-pointer place-items-center rounded-full text-fg3 transition-colors hover:bg-sunken hover:text-fg1">
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <div id={id} popover="auto" role="dialog" aria-label={info.name}
        className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-2xl bg-surface p-5 text-sm text-fg1 shadow-card backdrop:bg-black/20">
        <div className="text-base font-semibold">{info.name}</div>
        {info.plain && <div className="text-xs text-fg3">“{info.plain}”</div>}
        <p className="mt-3 text-fg2">{info.meaning}</p>
        <div className="mt-3 rounded-xl bg-sunken px-3 py-2 font-mono text-xs">{info.formula}</div>
        <p className="mt-3 text-xs text-fg3"><span className="font-medium text-fg2">Source:</span> {info.source}</p>
        <button type="button" popoverTarget={id} popoverTargetAction="hide" className="btn-quiet btn-sm mt-4">Close</button>
      </div>
    </>
  );
}

type Row = { key: string; kind: "line" | "less" | "subtotal" | "result"; label?: string };
type Block = { title?: string; plain?: string; rows: Row[]; channelOnly?: false };

const BLOCKS: Block[] = [
  { rows: [
    { key: "gross_sales", kind: "line" }, { key: "discounts", kind: "less" }, { key: "cancellations", kind: "less" },
    { key: "returns_rto", kind: "less" }, { key: "gst_collected", kind: "less" }, { key: "net_revenue", kind: "subtotal" },
    { key: "cogs", kind: "less" }, { key: "gross_profit", kind: "subtotal" },
  ] },
  { title: ACCOUNT_GROUPS[0].label, plain: ACCOUNT_GROUPS[0].plain, rows: [
    { key: "sell_shipping", kind: "less" }, { key: "sell_payment_fees", kind: "less" }, { key: "sell_packaging", kind: "less" },
    { key: "selling_total", kind: "less", label: "Total" }, { key: "cm1", kind: "subtotal" },
  ] },
  { title: ACCOUNT_GROUPS[1].label, plain: ACCOUNT_GROUPS[1].plain, rows: [
    { key: "mkt_ads", kind: "less" }, { key: "mkt_partner", kind: "less" }, { key: "mkt_offline_events", kind: "less" },
    { key: "marketing_total", kind: "less", label: "Total" }, { key: "cm2", kind: "subtotal" },
  ] },
  { title: ACCOUNT_GROUPS[2].label, plain: ACCOUNT_GROUPS[2].plain, rows: [
    { key: "opx_team", kind: "less" }, { key: "opx_software", kind: "less" }, { key: "opx_compliance", kind: "less" },
    { key: "opx_office", kind: "less" }, { key: "opx_to_confirm", kind: "less" },
    { key: "opex_total", kind: "less", label: "Total" }, { key: "ebitda", kind: "result" },
  ] },
];

/** Ledger lines that can be opened to their sub-categories. */
const LEDGER_LINES = new Set(["sell_shipping", "sell_payment_fees", "sell_packaging", "mkt_ads", "mkt_partner",
  "mkt_offline_events", "opx_team", "opx_software", "opx_compliance", "opx_office", "opx_to_confirm"]);

/** Lines worked out from orders: "Not available" while there are no sales figures at all. */
const SALES_LINES = new Set(["gross_sales", "discounts", "cancellations", "returns_rto", "gst_collected", "net_revenue",
  "cogs", "gross_profit", "cm1", "cm2", "ebitda", "orders", "aov", "rto_rate", "cancel_rate", "discount_pct",
  "repeat_rate", "cac_online", "offline_cost_per_order", "roas", "breakeven_net_revenue"]);

function NotAvailable({ why }: { why: string }) {
  return <span className="text-fg3">Not available<span className="block text-xs">{why}</span></span>;
}

const signed = (kind: Row["kind"], v: number) => (kind === "less" && v !== 0 ? `−${moneyExact(Math.abs(v))}` : moneyExact(v));

function amountCell(row: Row, line: Line | undefined, noSales: string | null) {
  if (!line) return <span className="text-fg3">Not available</span>;
  if (noSales && SALES_LINES.has(row.key)) return <NotAvailable why={noSales} />;
  if (!line.n && CONNECTOR_PENDING[row.key]) return <NotAvailable why={CONNECTOR_PENDING[row.key]} />;
  return <span className={line.value !== null && line.value < 0 && row.kind !== "less" ? "text-loss" : ""}>{signed(row.kind, line.value ?? 0)}</span>;
}

/** Profit or loss, on the profit lines only (not on revenue), and not on a zero. */
const PROFIT_LINES = new Set(["gross_profit", "cm1", "cm2", "ebitda"]);
function PlChip({ v }: { v: number | null }) {
  if (v === null || v === 0) return null;
  return v >= 0
    ? <span className="pill bg-gain-tint text-gain">Profit</span>
    : <span className="pill bg-loss-tint text-loss">Loss</span>;
}

/** The full statement with sub-categories and info buttons: the P&L card's table view. */
function MisStatement({ data, lines }: { data: MisData; lines: MisLines }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const net = lines.net_revenue?.value ?? 0;
  const then = data.then;
  const breakdown = data.breakdown.data ?? [];
  const blocks = data.channel === "all" ? BLOCKS : BLOCKS.slice(0, 3);
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const missing = lines.cogs_missing?.value ?? 0;

  // relative: keeps the screen-reader text of the arrows inside the scroll box, so a phone page never widens.
  // On phones the % and comparison columns are left out (the % sits under the amount; the chart shows the change).
  const wide = "hidden sm:table-cell";
  return (
      <div className="relative -mx-2 mt-4 overflow-x-auto">
        <table className="w-full text-sm sm:min-w-[36rem]">
          <thead>
            <tr className="text-left text-xs text-fg3">
              <th className="px-2 py-2 font-medium">Line</th>
              <th className="px-2 py-2 text-right font-medium">Amount</th>
              <th className={`${wide} px-2 py-2 text-right font-medium`}>% of net revenue</th>
              {data.comp && <th className={`${wide} px-2 py-2 text-right font-medium`}>{then ? compareLabel(data.range, data.comp) : "Comparison"}</th>}
            </tr>
          </thead>
          <tbody>
            {blocks.map((b, bi) => (
              <Fragment key={bi}>
                {b.title && (
                  <tr><td colSpan={4} className="px-2 pb-1 pt-5 text-xs font-medium uppercase tracking-[0.06em] text-fg3">
                    {b.title} <span className="normal-case tracking-normal">· {b.plain}</span>
                  </td></tr>
                )}
                {b.rows.map((r) => {
                  const line = lines[r.key];
                  if (r.key === "opx_to_confirm" && !line?.n) return null;
                  const info = MIS_INFO[r.key];
                  const strong = r.kind === "subtotal" || r.kind === "result";
                  const subs = LEDGER_LINES.has(r.key) ? breakdown.filter((x) => x.line === r.key) : [];
                  const isOpen = open.has(r.key);
                  const share = net && line && line.value !== null && !(CONNECTOR_PENDING[r.key] && !line.n) ? percent((line.value ?? 0) / net) : null;
                  return (
                    <Fragment key={r.key}>
                      <tr className={`${strong ? "border-t border-[var(--chart-grid)] font-semibold" : ""} ${r.kind === "result" ? "text-base" : ""}`}>
                        <td className="px-2 py-2">
                          <span className="flex items-center gap-1">
                            {subs.length > 0 ? (
                              <button type="button" onClick={() => toggle(r.key)} aria-expanded={isOpen}
                                className="flex cursor-pointer items-center gap-1 text-left hover:text-fg1">
                                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${isOpen ? "" : "-rotate-90"}`} aria-hidden="true" />
                                {r.label ?? info?.name ?? r.key}
                              </button>
                            ) : <span className={subs.length === 0 && LEDGER_LINES.has(r.key) ? "pl-[1.125rem]" : ""}>{r.label ?? info?.name ?? r.key}</span>}
                            {!r.label && <InfoButton k={r.key} />}
                            {PROFIT_LINES.has(r.key) && !data.noSales && <PlChip v={line?.value ?? null} />}
                          </span>
                          {r.key === "cogs" && missing > 0 && (
                            <span className="block pl-0.5 text-xs font-normal text-attention">Landing Cost incomplete: {missing} order{missing === 1 ? "" : "s"} with a product missing its Shopify cost</span>
                          )}
                          {r.key === "opx_to_confirm" && (
                            <a href="/transactions?view=move" className="block text-xs font-normal text-attention underline">Move these to the new categories</a>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right align-top tabular-nums sm:align-middle">
                          {amountCell(r, line, data.noSales)}
                          {share && <span className="block text-xs font-normal text-fg3 sm:hidden">{share} of net revenue</span>}
                        </td>
                        <td className={`${wide} whitespace-nowrap px-2 py-2 text-right tabular-nums text-fg2`}>{share ?? "—"}</td>
                        {data.comp && (
                          <td className={`${wide} whitespace-nowrap px-2 py-2 text-right tabular-nums text-fg2`}>
                            {then && !(data.noSales && SALES_LINES.has(r.key)) && !(CONNECTOR_PENDING[r.key] && !then[r.key]?.n) ? <span className="inline-flex items-center gap-2">{signed(r.kind, then[r.key]?.value ?? 0)}
                              {strong && line?.value != null && then[r.key]?.value != null && <Delta now={line.value} then={then[r.key].value!} />}</span> : "—"}
                          </td>
                        )}
                      </tr>
                      {isOpen && subs.map((s) => (
                        <tr key={s.category_id} className="text-fg2">
                          <td className="py-1.5 pl-6 pr-2 sm:pl-10">{s.label} <span className="text-xs text-fg3">· {s.n} {s.n === 1 ? "entry" : "entries"}</span></td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">−{moneyExact(s.value)}</td>
                          <td className={`${wide} whitespace-nowrap px-2 py-1.5 text-right tabular-nums`}>{net ? percent(s.value / net) : "—"}</td>
                          {data.comp && <td className={wide} />}
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
  );
}

const pctNote = (v: number | null | undefined, net: number) => (net && v != null ? `${percent(v / net)} of net revenue` : undefined);

/** Profit at each level, Net Revenue down to EBITDA (CM2 for one channel). Losses are drawn in red. */
function ProfitCard({ data, lines }: { data: MisData; lines: MisLines }) {
  const all = data.channel === "all";
  const then = data.then;
  const net = lines.net_revenue?.value ?? 0;
  const keys = ["net_revenue", "gross_profit", "cm1", "cm2", ...(all ? ["ebitda"] : [])];
  const cmpName = data.comp && then ? compareLabel(data.range, data.comp) : undefined;
  const missing = lines.cogs_missing?.value ?? 0;
  return (
    <ChartCard title="Profit and loss" className="xl:col-span-7"
      sub={`${rangeLabel(data.range)} · ${CHANNEL_NAME[data.channel]}${all ? "" : " · stops at CM2: Operating Expenses are not split by channel"}`}
      tableView={<MisStatement data={data} lines={lines} />}>
      {data.noSales ? (
        <p className="mt-4 text-sm text-fg3">Not available: {data.noSales}. Expenses are below, and in Show table.</p>
      ) : (
        <>
          <HBars format={moneyShort} compareName={cmpName}
            rows={keys.map((k) => ({
              id: k, label: MIS_INFO[k].name, value: lines[k]?.value ?? 0,
              compare: then ? then[k]?.value ?? 0 : null,
              note: k === "net_revenue" ? `${(lines.orders?.value ?? 0).toLocaleString("en-IN")} orders` : pctNote(lines[k]?.value, net),
            }))} />
          {missing > 0 && <p className="mt-4 text-xs text-attention">Landing Cost incomplete: {missing} order{missing === 1 ? "" : "s"} with a product missing its Shopify cost, so their cost of goods is not counted.</p>}
          <p className="mt-3 text-xs text-fg3">Show table for every line, with sub-categories and what each one means.</p>
        </>
      )}
    </ChartCard>
  );
}

/** Where net revenue went: cost of goods and the three expense groups. */
function CostsCard({ data, lines }: { data: MisData; lines: MisLines }) {
  const all = data.channel === "all";
  const then = data.then;
  const net = data.noSales ? 0 : lines.net_revenue?.value ?? 0;
  const items = [
    ...(data.noSales ? [] : [{ k: "cogs", label: MIS_INFO.cogs.name }]),
    { k: "selling_total", label: ACCOUNT_GROUPS[0].label },
    { k: "marketing_total", label: ACCOUNT_GROUPS[1].label },
    ...(all ? [{ k: "opex_total", label: ACCOUNT_GROUPS[2].label }] : []),
  ];
  const cmpName = data.comp && then ? compareLabel(data.range, data.comp) : undefined;
  const rows = items.map((i) => ({ ...i, value: Math.abs(lines[i.k]?.value ?? 0), prev: then ? Math.abs(then[i.k]?.value ?? 0) : null }))
    .filter((r) => r.value !== 0 || (r.prev ?? 0) !== 0);
  return (
    <ChartCard title="Where the money went" sub={`${rangeLabel(data.range)} · ${CHANNEL_NAME[data.channel]}`} className="xl:col-span-5"
      table={{ columns: ["Cost", "Amount", "% of net revenue", ...(cmpName ? [cmpName] : [])],
        rows: rows.map((r) => [r.label, moneyExact(r.value), net ? percent(r.value / net) : "—", ...(cmpName ? [moneyExact(r.prev ?? 0)] : [])]) }}>
      {rows.every((r) => r.value === 0) ? <p className="mt-4 text-sm text-fg3">No costs in {rangeLabel(data.range)}.</p> : (
        <HBars format={moneyShort} compareName={cmpName} higherIsBetter={false}
          rows={rows.map((r) => ({ id: r.k, label: r.label, value: r.value, compare: r.prev, note: pctNote(r.value, net) }))} />
      )}
    </ChartCard>
  );
}

const KEY_NUMBERS: { key: string; unit: "count" | "money" | "ratio" | "times"; allOnly?: boolean }[] = [
  { key: "orders", unit: "count" }, { key: "aov", unit: "money" }, { key: "rto_rate", unit: "ratio" },
  { key: "cancel_rate", unit: "ratio" }, { key: "discount_pct", unit: "ratio" }, { key: "repeat_rate", unit: "ratio" },
  { key: "cac_online", unit: "money" }, { key: "offline_cost_per_order", unit: "money" }, { key: "roas", unit: "times" },
  { key: "breakeven_net_revenue", unit: "money", allOnly: true }, { key: "abandoned_carts", unit: "count" },
];

function keyValue(k: (typeof KEY_NUMBERS)[number], line: Line | undefined, noSales: string | null, channel: string) {
  if (k.key === "abandoned_carts") return { text: "Not available", note: CONNECTOR_PENDING.abandoned_carts };
  if (noSales) return { text: "Not available", note: noSales };
  if ((k.key === "cac_online" || k.key === "roas") && channel !== "all" && channel !== "shopify") return { text: "Not available", note: "An Online figure" };
  if (k.key === "offline_cost_per_order" && channel !== "all" && channel !== "offline") return { text: "Not available", note: "An Offline figure" };
  if (!line || line.value === null) return { text: "Not available", note: "Nothing to divide by in this period" };
  const v = line.value;
  if (k.unit === "count") return { text: v.toLocaleString("en-IN") };
  if (k.unit === "money") return { text: money(v) };
  if (k.unit === "times") return { text: `${v.toFixed(2)}×` };
  return { text: percent(v) };
}

function KeyNumbers({ lines, channel, noSales }: { lines: MisLines; channel: string; noSales: string | null }) {
  return (
    <Card className="p-5 sm:p-6" label="Key numbers">
      <h2 className="section-title">Key numbers</h2>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-4">
        {KEY_NUMBERS.filter((k) => !k.allOnly || channel === "all").map((k) => {
          const v = keyValue(k, lines[k.key], noSales, channel);
          return (
            <div key={k.key} className="min-w-0">
              <dt className="flex items-center gap-1 text-xs text-fg2">{MIS_INFO[k.key].name}<InfoButton k={k.key} /></dt>
              <dd className={v.note ? "mt-1 text-base text-fg3" : "figure mt-0.5 text-xl"}>{v.text}</dd>
              {v.note && <dd className="text-xs text-fg3">{v.note}</dd>}
            </div>
          );
        })}
      </dl>
    </Card>
  );
}

function Headline({ label, k, line, then, unit = "money", noSales, note }: {
  label: string; k: string; line?: Line; then?: Line; unit?: "money" | "count"; noSales: string | null; note?: string;
}) {
  const v = noSales ? null : line?.value;
  return (
    <Card className="p-5" label={label}>
      <div className="flex items-center gap-1 text-sm text-fg2">{label}<InfoButton k={k} /></div>
      {v == null
        ? <div className="mt-2 text-lg text-fg3">Not available{noSales && <span className="block text-xs">{noSales}</span>}</div>
        : <div className={`figure mt-1 text-3xl ${v < 0 ? "text-loss" : ""}`}>{unit === "count" ? v.toLocaleString("en-IN") : money(v)}</div>}
      {then?.value != null && v != null && <div className="mt-1"><Delta now={v} then={then.value} /></div>}
      {note && v != null && <div className="mt-1 text-xs text-attention">{note}</div>}
    </Card>
  );
}

function Channels({ data, onChannel }: { data: MisData; onChannel: (id: string) => void }) {
  if (!data.channels) return null;
  if (data.channels.error) return <Card className="p-5 text-sm text-loss">Could not load the channels: {data.channels.error}</Card>;
  const shown = (data.channels.data ?? []).filter((c) => !misEmpty(c.lines))
    .sort((a, b) => (b.lines.net_revenue?.value ?? 0) - (a.lines.net_revenue?.value ?? 0));
  const row = (lines: MisLines) => {
    const net = lines.net_revenue?.value ?? 0;
    const cm2 = lines.cm2?.value ?? 0;
    return { net, cm2, orders: lines.orders?.value ?? 0, margin: net ? percent(cm2 / net) : "—" };
  };
  return (
    <ChartCard title="Sales channels" sub={`Net revenue · ${rangeLabel(data.range)}`} className="xl:col-span-5"
      table={{ columns: ["Channel", "Net revenue", "Orders", "CM2", "CM2 margin"],
        rows: shown.map(({ id, lines }) => { const r = row(lines); return [CHANNEL_NAME[id], moneyExact(r.net), r.orders.toLocaleString("en-IN"), moneyExact(r.cm2), r.margin]; }) }}>
      {shown.length === 0 ? <p className="mt-4 text-sm text-fg3">No sales in {rangeLabel(data.range)}.</p> : (
        <HBars format={moneyShort}
          rows={shown.map(({ id, lines }) => {
            const r = row(lines);
            return {
              id, label: CHANNEL_NAME[id], value: r.net,
              note: <>CM2 margin {r.margin} · {r.orders.toLocaleString("en-IN")} orders · <button type="button" className="-my-2 cursor-pointer px-1 py-2 underline hover:text-fg1" onClick={() => onChannel(id)}>Open</button></>,
            };
          })} />
      )}
    </ChartCard>
  );
}

function Events({ data }: { data: MisData }) {
  const rows = data.events.data ?? [];
  if (data.channel !== "all" && data.channel !== "offline") return null;
  return (
    <ChartCard title="Cost per event" sub={`Offline events · ${rangeLabel(data.range)}`}
      table={{ columns: ["Event", "Spent", "Entries"], rows: rows.map((r) => [r.event, moneyExact(r.value), String(r.n)]) }}>
      {rows.length === 0 ? <p className="mt-4 text-sm text-fg3">No Offline events expenses in this period.</p> : (
        <HBars format={moneyShort} higherIsBetter={false}
          rows={rows.map((r) => ({ id: r.event, label: r.event, value: r.value, note: `${r.n} ${r.n === 1 ? "entry" : "entries"}` }))} />
      )}
    </ChartCard>
  );
}

const TOP_PRODUCTS = 8;

/** Net revenue and margin by product (Shopify line items). Show table lists every product. */
function Products({ data }: { data: MisData }) {
  if (data.noSales) return null;
  if (data.products.error) return <Card className="p-5 text-sm text-loss">Could not load sales by product: {data.products.error}</Card>;
  const rows = data.products.data ?? [];
  const cov = data.coverage.data ?? null;
  const shown = rows.slice(0, TOP_PRODUCTS);
  const noCost = rows.filter((r) => r.units_no_cost > 0);
  const marginOf = (r: (typeof rows)[number]) => (r.margin == null ? null : percent(r.margin));
  // returns per product: units shipped and returned on all the period's orders (mis_product_returns)
  const returns = new Map((data.productReturns.data ?? []).map((x) => [x.product_key, x]));
  const returnOf = (key: string) => returns.get(key);
  const returnNote = (key: string) => {
    const x = returnOf(key);
    return x && x.return_rate != null ? ` · ${percent(x.return_rate)} returned` : "";
  };
  return (
    <ChartCard title="Sales by product" sub={`Net revenue · ${rangeLabel(data.range)} · ${CHANNEL_NAME[data.channel]}`}
      table={{ columns: ["Product", "Units", "Net revenue", "Cost of goods", "Gross profit", "Margin", "Orders", "Units shipped", "Returned or RTO", "Return rate"],
        rows: rows.map((r) => [r.title, r.units.toLocaleString("en-IN"), moneyExact(r.net),
          r.cogs == null ? "No Shopify cost" : moneyExact(r.cogs), r.gross_profit == null ? "—" : moneyExact(r.gross_profit),
          marginOf(r) ?? "—", r.orders.toLocaleString("en-IN"),
          (returnOf(r.product_key)?.units_shipped ?? 0).toLocaleString("en-IN"), (returnOf(r.product_key)?.units_returned ?? 0).toLocaleString("en-IN"),
          returnOf(r.product_key)?.return_rate == null ? "—" : percent(returnOf(r.product_key)!.return_rate!)]) }}>
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-fg3">
          {cov && cov.kept_orders > 0
            ? "No product details for these orders yet. Products show for orders synced from now on."
            : `No sales in ${rangeLabel(data.range)}.`}
        </p>
      ) : (
        <>
          <HBars format={moneyShort}
            rows={shown.map((r) => ({
              id: r.product_key, label: r.title, value: r.net,
              note: `${marginOf(r) ? `${marginOf(r)} margin` : "Margin not available: no Shopify cost"} · ${r.units.toLocaleString("en-IN")} unit${r.units === 1 ? "" : "s"}${returnNote(r.product_key)}`,
            }))} />
          {rows.length > TOP_PRODUCTS && <p className="mt-3 text-xs text-fg3">{rows.length - TOP_PRODUCTS} more product{rows.length - TOP_PRODUCTS === 1 ? "" : "s"} in Show table.</p>}
          {returns.size > 0 && <p className="mt-3 text-xs text-fg3">Returned: units on RTO or returned orders ÷ units shipped, counting every order of the period (not only kept ones).</p>}
          {noCost.length > 0 && (
            <p className="mt-3 text-xs text-attention">
              Landing Cost incomplete: {noCost.slice(0, 3).map((r) => r.title).join(", ")}{noCost.length > 3 ? ` and ${noCost.length - 3} more` : ""} {noCost.length === 1 ? "has" : "have"} no cost in Shopify, so {noCost.length === 1 ? "its" : "their"} margin is not shown.
            </p>
          )}
        </>
      )}
      {cov && cov.kept_orders > 0 && cov.orders_with_lines < cov.kept_orders && (
        <p className="mt-3 text-xs text-fg3">
          Product details cover {cov.orders_with_lines.toLocaleString("en-IN")} of {cov.kept_orders.toLocaleString("en-IN")} orders:
          {" "}{moneyExact(cov.net_without_lines)} of net revenue is from orders without product details, mostly orders synced before they were read.
        </p>
      )}
      {cov && cov.orders_with_lines > 0 && cov.order_level !== 0 && (
        <p className="mt-3 text-xs text-fg3">
          {cov.order_level < 0
            ? `Products add up to ${moneyExact(-cov.order_level)} more than their orders' net revenue: amounts such as GST on shipping come off the order, not a product.`
            : `${moneyExact(cov.order_level)} of their orders' net revenue is at order level, not in any product (for example a discount on shipping).`}
        </p>
      )}
    </ChartCard>
  );
}

const STATUS_NAME: Record<string, string> = {
  placed: "Placed", fulfilled: "Fulfilled", delivered: "Delivered", cancelled: "Cancelled", rto: "RTO", returned: "Returned",
};
const PAYMENT_NAME: Record<string, string> = { prepaid: "Prepaid", cod: "COD" };
const CUSTOMER_NAME: Record<string, string> = { new: "New customer", returning: "Returning customer" };

/** Every order in the period, one row each; only kept orders count in the MIS. */
function OrdersTable({ rows }: { rows: OrderRow[] }) {
  if (rows.length === 0) return <p className="mt-4 text-sm text-fg3">No orders in this period.</p>;
  const head = ["Order", "Date", "Channel", "Status", "Payment", "Customer", "Courier", "Ad source", "Discount code", "Products",
    "Net revenue", "Cost of goods", "Gross profit", "Margin", "Refunded", "Shipping charged"];
  const RIGHT = 10;
  const status = (r: OrderRow) => `${STATUS_NAME[r.status] ?? r.status}${r.kept ? "" : " · not counted"}`;
  return (
    <>
    <ul className="thin-scroll relative mt-4 grid max-h-[36rem] gap-2.5 overflow-y-auto sm:hidden">
      {rows.map((r) => (
        <li key={r.order_name} className={`rounded-xl bg-sunken px-3.5 py-3 text-sm ${r.kept ? "" : "text-fg3"}`}>
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-medium">{r.order_name}</span>
            <span className="font-semibold tabular-nums">{moneyExact(r.net)}</span>
          </div>
          <p className="mt-0.5 text-xs text-fg2">
            {dayLabel(r.placed_on)} · {CHANNEL_NAME[r.channel] ?? r.channel} · {status(r)}{r.payment_mode ? ` · ${PAYMENT_NAME[r.payment_mode] ?? r.payment_mode}` : ""}
          </p>
          <p className="mt-1.5">{r.products ?? <span className="text-fg3">No product details</span>}</p>
          {(r.customer || r.couriers || r.ad_source || r.discount_codes) && (
            <p className="mt-1 text-xs text-fg2">
              {[r.customer && CUSTOMER_NAME[r.customer], r.couriers && `Courier ${r.couriers}`, r.ad_source && `From ${r.ad_source}`,
                r.discount_codes && `Code ${r.discount_codes}`].filter(Boolean).join(" · ")}
            </p>
          )}
          {(r.refunded != null || (r.shipping_charged ?? 0) > 0) && (
            <p className="mt-1 text-xs text-fg2 tabular-nums">
              {[r.refunded != null && `Refunded ${moneyExact(r.refunded)}`, (r.shipping_charged ?? 0) > 0 && `Shipping charged ${moneyExact(r.shipping_charged!)}`].filter(Boolean).join(" · ")}
            </p>
          )}
          <p className="mt-1 text-xs text-fg2 tabular-nums">
            {r.cogs == null ? "No Shopify cost" : `Cost ${moneyExact(r.cogs)}`}
            {r.gross_profit != null && ` · Profit ${moneyExact(r.gross_profit)}`}
            {r.margin != null && ` · ${percent(r.margin)} margin`}
          </p>
        </li>
      ))}
    </ul>
    <div className="thin-scroll relative mt-4 hidden max-h-[32rem] overflow-auto sm:block">
      <table className="w-full min-w-[88rem] text-sm tabular-nums">
        <thead className="sticky top-0 bg-surface">
          <tr className="text-left text-fg3">
            {head.map((c, i) => <th key={c} className={`py-2 pr-3 font-medium whitespace-nowrap ${i >= RIGHT ? "text-right" : ""}`}>{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.order_name} className={`border-t border-line align-top ${r.kept ? "" : "text-fg3"}`}>
              <td className="py-2 pr-3 font-medium whitespace-nowrap">{r.order_name}</td>
              <td className="py-2 pr-3 whitespace-nowrap">{dayLabel(r.placed_on)}</td>
              <td className="py-2 pr-3 whitespace-nowrap">{CHANNEL_NAME[r.channel] ?? r.channel}</td>
              <td className="py-2 pr-3 whitespace-nowrap">{STATUS_NAME[r.status] ?? r.status}{r.kept ? null : <span className="block text-xs">Not counted</span>}</td>
              <td className="py-2 pr-3 whitespace-nowrap">{r.payment_mode ? PAYMENT_NAME[r.payment_mode] ?? r.payment_mode : "—"}</td>
              <td className="py-2 pr-3 whitespace-nowrap">{r.customer ? CUSTOMER_NAME[r.customer] ?? r.customer : "—"}</td>
              <td className="py-2 pr-3 whitespace-nowrap capitalize">{r.couriers ?? "—"}</td>
              <td className="max-w-[12rem] py-2 pr-3">{r.ad_source ?? "—"}</td>
              <td className="max-w-[10rem] py-2 pr-3">{r.discount_codes ?? "—"}</td>
              <td className="max-w-[16rem] py-2 pr-3">{r.products ?? <span className="text-fg3">No product details</span>}</td>
              <td className="py-2 pr-3 text-right whitespace-nowrap">{moneyExact(r.net)}</td>
              <td className="py-2 pr-3 text-right whitespace-nowrap">{r.cogs == null ? "No Shopify cost" : moneyExact(r.cogs)}</td>
              <td className="py-2 pr-3 text-right whitespace-nowrap">{r.gross_profit == null ? "—" : moneyExact(r.gross_profit)}</td>
              <td className="py-2 pr-3 text-right whitespace-nowrap">{r.margin == null ? "—" : percent(r.margin)}</td>
              <td className="py-2 pr-3 text-right whitespace-nowrap">{r.refunded == null ? "—" : moneyExact(r.refunded)}</td>
              <td className="py-2 pr-3 text-right whitespace-nowrap">{(r.shipping_charged ?? 0) > 0 ? moneyExact(r.shipping_charged!) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

/** Orders kept, cancelled and returned in the period; Show table lists every order. */
function Orders({ data, lines }: { data: MisData; lines: MisLines }) {
  if (data.noSales) return null;
  if (data.orders.error) return <Card className="p-5 text-sm text-loss">Could not load the orders: {data.orders.error}</Card>;
  const rows = data.orders.data ?? [];
  const placed = lines.orders_placed?.value ?? 0;
  const cancelRate = lines.cancel_rate?.value;
  const rtoRate = lines.rto_rate?.value;
  const bars = [
    { id: "kept", label: "Kept", value: lines.orders?.value ?? 0, note: `${placed.toLocaleString("en-IN")} placed in all` },
    { id: "cancelled", label: "Cancelled", value: lines.cancelled_orders?.value ?? 0,
      note: cancelRate == null ? undefined : `${percent(cancelRate)} of orders placed` },
    { id: "rto", label: "Returned or RTO", value: lines.rto_orders?.value ?? 0,
      note: rtoRate == null ? undefined : `${percent(rtoRate)} of orders shipped` },
  ];
  const count = (v: number) => Math.round(v).toLocaleString("en-IN");
  return (
    <ChartCard title="Orders" sub={`${rangeLabel(data.range)} · ${CHANNEL_NAME[data.channel]}`}
      tableView={<>
        <OrdersTable rows={rows} />
        {rows.length >= 2000 && <p className="mt-2 text-xs text-fg3">Showing the newest 2,000 orders.</p>}
      </>}>
      {placed === 0 ? <p className="mt-4 text-sm text-fg3">No orders in {rangeLabel(data.range)}.</p> : (
        <>
          <HBars format={count} rows={bars} />
          <p className="mt-3 text-xs text-fg3">
            Show table for every order: payment, customer, courier, ad source, discount code, products, net revenue, cost, margin,
            refunds and shipping charged.
          </p>
        </>
      )}
    </ChartCard>
  );
}

function Sources({ data }: { data: MisData }) {
  const rows = data.sources.data;
  if (!rows) return null;
  return (
    <Card className="p-5 sm:p-6" label="Data sources">
      <h2 className="section-title">Where the numbers come from</h2>
      <ul className="mt-3 grid gap-2 text-sm">
        {rows.length === 0 && <li className="text-fg3">No connections yet. Orders appear once Shopify is connected.</li>}
        {rows.map((s) => (
          <li key={s.id} className="flex flex-wrap justify-between gap-2">
            <span>{SOURCE_NAME[s.kind] ?? s.kind}{s.display_name ? <span className="text-fg3"> · {s.display_name}</span> : null}</span>
            <span className={s.status === "error" ? "text-loss" : "text-fg2"}>
              {s.status === "error" ? "Sync failing · " : ""}{s.last_synced_at ? `last synced ${dayLabel(s.last_synced_at.slice(0, 10))}, ${new Date(s.last_synced_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}` : "never synced"}
            </span>
          </li>
        ))}
        <li className="flex justify-between gap-2"><span>Expenses</span><span className="text-fg2">added by you, live</span></li>
      </ul>
    </Card>
  );
}

export function MisView({ data, onChannel }: { data: MisData; onChannel: (id: string) => void }) {
  if (data.now.error) return <Card className="p-5 text-sm text-loss">Could not load the MIS: {data.now.error}</Card>;
  const lines = data.now.data!;
  const then = data.then ?? undefined;
  const all = data.channel === "all";
  const monthly = data.monthly.data ?? [];
  const resultKey = all ? "ebitda" : "cm2";
  const common = lines.common_cost?.value ?? 0;
  const cmpName = data.comp ? compareLabel(data.range, data.comp) : undefined;
  const tile = (key: string) => ({ key, value: lines[key]?.value ?? 0, previous: data.comp ? then?.[key]?.value ?? 0 : null });
  const trend = (key: "net_revenue" | "ebitda" | "cm2", title: string) => (
    <ChartCard title={title} sub={`${CHANNEL_NAME[data.channel]}`}
      table={{ columns: ["Month", title.replace(" by month", "")], rows: monthly.map((m) => [monthLabel(m.month), moneyExact(m[key] ?? 0)]) }}>
      <MonthBars key={`${monthly[0]?.month}-${key}`} data={monthly.map((m) => ({ month: m.month, value: m[key] ?? 0 }))}
        selected={data.range.to.slice(0, 8) + "01"} short={moneyShort} full={money} />
    </ChartCard>
  );
  return (
    <motion.div initial="hidden" animate="show" variants={{ show: { transition: { staggerChildren: 0.04 } } }} className="grid gap-3 sm:gap-4">
      {misEmpty(lines) && (
        <motion.p variants={cardV} className="rounded-xl bg-sunken px-4 py-3 text-sm text-fg2">
          No orders or expenses in {rangeLabel(data.range)}. Pick another period, or connect Shopify and add expenses.
        </motion.p>
      )}
      {data.noSales ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Headline label="Net Revenue" k="net_revenue" noSales={data.noSales} />
          <Headline label="Orders" k="orders" noSales={data.noSales} />
          <Headline label="Average Order Value" k="aov" noSales={data.noSales} />
          <Headline label={all ? "EBITDA" : "CM2"} k={resultKey} noSales={data.noSales} />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          <StatTile tile={tile("net_revenue")} hero label="Net Revenue" compareLabel={cmpName} emptyCompare={!!data.comp && !then} />
          <StatTile tile={tile("orders")} compareLabel={cmpName} emptyCompare={!!data.comp && !then} />
          <StatTile tile={tile("aov")} compareLabel={cmpName} emptyCompare={!!data.comp && !then} />
          <StatTile tile={tile(resultKey)} label={all ? "EBITDA" : "CM2"} compareLabel={cmpName} emptyCompare={!!data.comp && !then} />
        </div>
      )}
      {!all && common !== 0 && (
        <motion.p variants={cardV} className="rounded-xl bg-attention-tint px-4 py-3 text-sm text-attention">
          Common costs not included: {moneyExact(common)} of order and marketing costs is shared by every channel and is not split,
          so this channel's CM2 is before them. Operating Expenses are not split either.
        </motion.p>
      )}
      <div className="grid gap-3 sm:gap-4 xl:grid-cols-12">
        <ProfitCard data={data} lines={lines} />
        {all && !data.noSales ? <Channels data={data} onChannel={onChannel} /> : <CostsCard data={data} lines={lines} />}
      </div>
      {all && !data.noSales && (
        <div className="grid gap-3 sm:gap-4 xl:grid-cols-12">
          <div className="xl:col-span-5 grid"><CostsCard data={data} lines={lines} /></div>
          <div className="xl:col-span-7 grid"><KeyNumbers lines={lines} channel={data.channel} noSales={data.noSales} /></div>
        </div>
      )}
      {!(all && !data.noSales) && <KeyNumbers lines={lines} channel={data.channel} noSales={data.noSales} />}
      <Products data={data} />
      <Orders data={data} lines={lines} />
      <MisInsights data={data} />
      {monthly.length > 1 && !data.noSales && (
        <div className="grid gap-3 sm:gap-4 lg:grid-cols-2">
          {trend("net_revenue", "Net Revenue by month")}
          {trend(resultKey, all ? "EBITDA by month" : "CM2 by month")}
        </div>
      )}
      <div className="grid gap-3 sm:gap-4 lg:grid-cols-2">
        <Events data={data} />
        <Sources data={data} />
      </div>
    </motion.div>
  );
}
