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
import { type Line, type MisData, type MisLines, misEmpty } from "@/lib/mis";
import { CONNECTOR_PENDING, MIS_INFO } from "@/lib/misInfo";
import { CHANNELS, compareLabel, rangeLabel } from "@/lib/period";
import { Card, cardV } from "./kit";
import { StatTile } from "./StatTile";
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

  return (
      <div className="-mx-2 mt-4 overflow-x-auto">
        <table className="w-full min-w-[36rem] text-sm">
          <thead>
            <tr className="text-left text-xs text-fg3">
              <th className="px-2 py-2 font-medium">Line</th>
              <th className="px-2 py-2 text-right font-medium">Amount</th>
              <th className="px-2 py-2 text-right font-medium">% of net revenue</th>
              {data.comp && <th className="px-2 py-2 text-right font-medium">{then ? compareLabel(data.range, data.comp) : "Comparison"}</th>}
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
                        <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{amountCell(r, line, data.noSales)}</td>
                        <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-fg2">{net && line && line.value !== null && !(CONNECTOR_PENDING[r.key] && !line.n) ? percent((line.value ?? 0) / net) : "—"}</td>
                        {data.comp && (
                          <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-fg2">
                            {then && !(data.noSales && SALES_LINES.has(r.key)) && !(CONNECTOR_PENDING[r.key] && !then[r.key]?.n) ? <span className="inline-flex items-center gap-2">{signed(r.kind, then[r.key]?.value ?? 0)}
                              {strong && line?.value != null && then[r.key]?.value != null && <Delta now={line.value} then={then[r.key].value!} />}</span> : "—"}
                          </td>
                        )}
                      </tr>
                      {isOpen && subs.map((s) => (
                        <tr key={s.category_id} className="text-fg2">
                          <td className="py-1.5 pl-10 pr-2">{s.label} <span className="text-xs text-fg3">· {s.n} {s.n === 1 ? "entry" : "entries"}</span></td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">−{moneyExact(s.value)}</td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">{net ? percent(s.value / net) : "—"}</td>
                          {data.comp && <td />}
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
              note: <>CM2 margin {r.margin} · {r.orders.toLocaleString("en-IN")} orders · <button type="button" className="cursor-pointer underline hover:text-fg1" onClick={() => onChannel(id)}>Open</button></>,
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
