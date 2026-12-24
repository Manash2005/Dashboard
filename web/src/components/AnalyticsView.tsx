"use client";

// Analytics: the business in depth. Profit and loss from GMV to EBITDA, where
// it changes month to month, which channels and costs drive it, and how
// marketing, couriers and cash behave. Every card says which filters it
// follows: a card that cannot split by channel carries an "All channels" tag.
import { motion } from "motion/react";
import type { AnalyticsData, Pnl, Settled } from "@/lib/analytics";
import { money, moneyShort, monthLabel, percent } from "@/lib/format";
import { CHANNELS, compareLabel, rangeLabel, wholeMonths } from "@/lib/period";
import { cardV } from "./kit";
import { StatTile } from "./StatTile";
import { ChartCard, Delta, HBars, MonthBars } from "./viz";

type Kind = "total" | "less" | "subtotal" | "result";
const LINES: { key: string; label: string; kind: Kind }[] = [
  { key: "gmv", label: "GMV", kind: "total" },
  { key: "discounts", label: "discounts", kind: "less" },
  { key: "returns", label: "returns and RTO", kind: "less" },
  { key: "cancellations", label: "cancellations", kind: "less" },
  { key: "gst", label: "GST collected", kind: "less" },
  { key: "net_revenue", label: "Net revenue", kind: "subtotal" },
  { key: "cogs", label: "cost of goods sold", kind: "less" },
  { key: "gross_profit", label: "Gross profit", kind: "subtotal" },
  { key: "outward_shipping", label: "outward shipping", kind: "less" },
  { key: "travel_other", label: "travel, food and other", kind: "less" },
  { key: "cm1", label: "CM1", kind: "subtotal" },
  { key: "marketing", label: "marketing", kind: "less" },
  { key: "commissions", label: "commissions", kind: "less" },
  { key: "payment_gateway", label: "payment gateway", kind: "less" },
  { key: "other_variable", label: "other variable costs", kind: "less" },
  { key: "software", label: "software", kind: "less" },
  { key: "ebitda", label: "EBITDA", kind: "result" },
];

const PLATFORM = { meta: "Meta ads", google: "Google ads", other: "Other marketing" } as const;
const CHANNEL_NAME = Object.fromEntries(CHANNELS.map((c) => [c.id, c.label])) as Record<string, string>;
const COURIER = (c: string) => ({ shadowfax: "Shadowfax", delhivery: "Delhivery", velocity: "Velocity" } as Record<string, string>)[c] ?? c;

const pctOf = (v: number, base: number) => (base ? percent(v / base) : "—");
/** A P&L amount as the statement shows it: deductions with a minus sign, in both columns. */
const lineAmount = (kind: string, v: number) => (kind === "less" && v !== 0 ? `−${moneyShort(Math.abs(v))}` : moneyShort(v));

/** No figures at all. Costs entered by hand count, so a month with expenses but no orders is not empty. */
const isEmpty = (p: Pnl | null | undefined) => !p || Object.values(p).every((v) => (v ?? 0) === 0);
/** Says so when a comparison was asked for and that period has no data. */
/** The comparison period's name, marked "(full month)" while the period itself is month to date. */
const compName = (data: AnalyticsData) => (data.comp ? compareLabel(data.range, data.comp) : undefined);
const noCompare = (data: AnalyticsData, then: unknown) => (data.comp && !then ? ` · no data for ${compName(data)}` : "");

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <motion.h2 variants={cardV} className="px-1 text-sm font-medium uppercase tracking-[0.06em] text-fg3">{title}</motion.h2>
      {children}
    </section>
  );
}

function Failed({ title, error, className = "" }: { title: string; error: string; className?: string }) {
  return (
    <motion.section variants={cardV} className={`card ${className}`}>
      <h2 className="section-title">{title}</h2>
      <p className="mt-2 text-sm text-loss">Could not load: {error}</p>
    </motion.section>
  );
}

/** Renders a card from a settled load: hidden without permission, an error card on failure. */
function Load<T>({ s, title, className, children }: {
  s: Settled<T> | null;
  title: string;
  className?: string;
  children: (data: T) => React.ReactNode;
}) {
  if (!s) return null;
  if (s.error) return <Failed title={title} error={s.error} className={className} />;
  return <>{children(s.data as T)}</>;
}

// ------------------------------------------------------------------ P&L statement
function Statement({ now, then, data, className }: { now: Pnl; then: Pnl | null; data: AnalyticsData; className?: string }) {
  const lines = LINES.filter((l) => l.key in now);
  const net = now.net_revenue ?? 0;
  const top = Math.max(1, Math.abs(now.gmv ?? 0));
  const cmpName = compName(data) ?? "";
  const showThen = !!then && !isEmpty(then);
  const ch = data.channel;
  return (
    <ChartCard title="Profit and loss" className={className}
      sub={`${rangeLabel(data.range)}${ch !== "all" ? ` · ${CHANNEL_NAME[ch]}` : ""}`}>
      <div className="thin-scroll relative -mx-1 mt-4 overflow-x-auto px-1">
        <table className="w-full min-w-[520px] text-sm tabular-nums">
          <thead>
            <tr className="text-left whitespace-nowrap text-fg3">
              <th className="py-2 pr-3 font-medium">Line</th>
              <th className="py-2 pr-3 font-medium"><span className="sr-only">Share of GMV</span></th>
              <th className="py-2 pr-3 text-right font-medium">Amount</th>
              <th className="py-2 pr-3 text-right font-medium">% of net rev.</th>
              {showThen && <th className="py-2 pr-16 text-right font-medium">{cmpName}</th>}
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const v = now[l.key] ?? 0;
              const strong = l.kind !== "less";
              const neg = v < 0 && strong;
              const bar = l.kind === "less"
                ? "bg-[var(--chart-1)] opacity-45"
                : neg ? "bg-loss" : "bg-primary-strong dark:bg-[var(--forest-400)]";
              return (
                <tr key={l.key} className={`border-t border-line ${l.kind === "subtotal" || l.kind === "result" ? "bg-sunken/60" : ""}`}>
                  <td className={`py-2 pr-3 whitespace-nowrap ${strong ? "font-semibold" : "pl-4 text-fg2"}`}>
                    {l.kind === "less" ? `Less: ${l.label}` : l.label}
                  </td>
                  <td className="w-[22%] py-2 pr-3" aria-hidden="true">
                    <div className="h-2 overflow-hidden rounded-full">
                      <motion.div initial={{ width: 0 }} animate={{ width: `${Math.min(100, (Math.abs(v) / top) * 100)}%` }}
                        transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1], delay: 0.2 }}
                        className={`h-full rounded-full ${bar}`} />
                    </div>
                  </td>
                  <td className={`py-2 pr-3 text-right whitespace-nowrap ${strong ? "font-semibold" : ""} ${neg ? "text-loss" : ""}`}
                    title={money(v)}>
                    {lineAmount(l.kind, v)}
                  </td>
                  <td className="py-2 pr-3 text-right text-fg2">{l.key === "gmv" ? "" : pctOf(v, net)}</td>
                  {showThen && (
                    <td className="py-2 text-right whitespace-nowrap">
                      <span className="inline-flex items-baseline gap-2">
                        <span className="text-fg2">{lineAmount(l.kind, then![l.key] ?? 0)}</span>
                        <span className="inline-block w-14 text-left"><Delta now={v} then={then![l.key] ?? 0} higherIsBetter={l.kind !== "less"} /></span>
                      </span>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-fg3">
        GMV is order value before discounts, including GST, for orders placed in the period. Shipping charged to customers is not included.
        {ch !== "all" && " Costs below CM1 are not split by channel, so a channel's statement stops at CM1."}
        {then && isEmpty(then) && ` Nothing in ${cmpName} to compare with.`}
      </p>
    </ChartCard>
  );
}

// ------------------------------------------------------------------ unit economics
function UnitEconomics({ now, then, data }: { now: Pnl; then: Pnl | null; data: AnalyticsData }) {
  const items = [
    { key: "orders", label: "Orders", show: (v: number) => Math.round(v).toLocaleString("en-IN") },
    { key: "aov", label: "Average order value", show: moneyShort },
    { key: "cm1_per_order", label: "CM1 per order", show: moneyShort },
  ];
  const cmp = then && !isEmpty(then) ? then : null;
  return (
    <ChartCard title="Per order" sub={rangeLabel(data.range)}>
      <dl className="mt-4 grid grid-cols-3 gap-3">
        {items.map((it) => (
          <div key={it.key} className="rounded-2xl bg-sunken px-3 py-3">
            <dt className="text-xs text-fg2">{it.label}</dt>
            <dd className={`figure mt-2 text-[22px] sm:text-[26px] ${(now[it.key] ?? 0) < 0 ? "text-loss" : ""}`}>{it.show(now[it.key] ?? 0)}</dd>
            {cmp && <dd className="mt-1.5"><Delta now={now[it.key] ?? 0} then={cmp[it.key] ?? 0} /></dd>}
          </div>
        ))}
      </dl>
    </ChartCard>
  );
}

// ------------------------------------------------------------------ channels
function Channels({ rows, data }: { rows: NonNullable<AnalyticsData["channels"]>["data"]; data: AnalyticsData }) {
  const list = (rows ?? []).map((r) => ({ ...r, net: r.now.net_revenue ?? 0 })).sort((a, b) => b.net - a.net);
  const cmpName = compName(data);
  return (
    <ChartCard title="Sales channels" sub={`Net revenue · ${rangeLabel(data.range)}${noCompare(data, list.some((r) => r.then))}`}
      table={{
        columns: ["Channel", "Net revenue", "Orders", "Avg order", "CM1", "CM1 margin"],
        rows: list.map((r) => [CHANNEL_NAME[r.id], money(r.net), String(r.now.orders ?? 0), money(r.now.aov ?? 0),
          money(r.now.cm1 ?? 0), percent(r.now.cm1_margin ?? 0)]),
      }}>
      <HBars format={moneyShort} compareName={cmpName}
        rows={list.map((r) => ({
          id: r.id, label: CHANNEL_NAME[r.id], value: r.net,
          compare: r.then && !isEmpty(r.then) ? r.then.net_revenue ?? 0 : null,
          note: <>CM1 margin {percent(r.now.cm1_margin ?? 0)} · {Math.round(r.now.orders ?? 0).toLocaleString("en-IN")} orders · avg {moneyShort(r.now.aov ?? 0)}</>,
        }))} />
    </ChartCard>
  );
}

// ------------------------------------------------------------------ checkouts
type CheckoutFigures = { recovery_rate: number; abandoned_checkout_value: number };
function Checkouts({ now, then, data, tag }: { now: CheckoutFigures; then: CheckoutFigures | null; data: AnalyticsData; tag?: string }) {
  return (
    <ChartCard title="Abandoned checkouts" sub={`${rangeLabel(data.range)}${noCompare(data, then)}`} tag={tag}>
      <dl className="mt-4 grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-sunken px-3 py-3">
          <dt className="text-xs text-fg2">Left in carts</dt>
          <dd className="figure mt-2 text-[24px]">{moneyShort(now.abandoned_checkout_value)}</dd>
          {then && <dd className="mt-1.5"><Delta now={now.abandoned_checkout_value} then={then.abandoned_checkout_value} higherIsBetter={false} /></dd>}
        </div>
        <div className="rounded-2xl bg-sunken px-3 py-3">
          <dt className="text-xs text-fg2">Recovered</dt>
          <dd className="figure mt-2 text-[24px]">{percent(now.recovery_rate)}</dd>
          {then && <dd className="mt-1.5"><Delta now={now.recovery_rate} then={then.recovery_rate} points /></dd>}
        </div>
      </dl>
    </ChartCard>
  );
}

// ------------------------------------------------------------------ trends
function Trend({ data, line, title }: { data: AnalyticsData; line: string; title: string }) {
  return (
    <Load s={data.monthly} title={title}>
      {(m) => {
        const thenMonths = m.then ?? null;
        const series = m.now.map((x, i) => ({
          month: x.month,
          value: x.lines[line] ?? 0,
          compare: thenMonths ? (thenMonths[i]?.lines[line] ?? 0) : null,
        }));
        const cmpMonth = (i: number) => (thenMonths?.[i] ? monthLabel(thenMonths[i].month, "short") : "");
        const partial = !wholeMonths(data.trend);
        return (
          <ChartCard title={title} sub={`${rangeLabel(data.trend)}${data.channel !== "all" ? ` · ${CHANNEL_NAME[data.channel]}` : ""}`}
            table={{
              columns: ["Month", title.replace(" by month", ""), ...(thenMonths ? ["Comparison"] : [])],
              rows: series.map((s, i) => [monthLabel(s.month), money(s.value), ...(thenMonths ? [`${money(s.compare ?? 0)} (${cmpMonth(i)})`] : [])]),
            }}>
            <MonthBars key={`${data.trend.from}-${line}`} data={series} selected={data.range.to.slice(0, 8) + "01"}
              short={moneyShort} full={money} compareName={thenMonths ? cmpMonth : undefined} />
            {partial && <p className="mt-2 text-xs text-fg3">First and last months count only the days inside the range.</p>}
          </ChartCard>
        );
      }}
    </Load>
  );
}

// ------------------------------------------------------------------ main
export function AnalyticsView({ data }: { data: AnalyticsData }) {
  const ch = data.channel;
  const tag = ch !== "all" ? "All channels" : undefined;
  const cmpName = compName(data);
  const pnl = data.pnl;

  if (!pnl && !data.costs && !data.marketing && !data.couriers && !data.checkout) {
    return (
      <motion.div variants={cardV} className="card">
        <h2 className="section-title">No figures for your role yet</h2>
        <p className="mt-1 text-sm text-fg2">Ask a founder of this company if you need finance, sales or logistics access.</p>
      </motion.div>
    );
  }

  return (
    <div className="space-y-7">
      <Section title="Profit">
        {!pnl && (
          <motion.p variants={cardV} className="card text-sm text-fg2">
            The P&amp;L needs finance, sales and logistics access together. Your role does not include all three.
          </motion.p>
        )}
        {!pnl && (
          <Load s={data.checkout} title="Abandoned checkouts">
            {(c) => <Checkouts now={c.now} then={c.then} data={data} tag={tag} />}
          </Load>
        )}
        <Load s={pnl} title="Profit and loss">
          {({ now, then }) => {
            const empty = !!then && isEmpty(then);
            const t = (key: string) => ({ key, value: now[key] ?? 0, previous: then ? then[key] ?? 0 : null });
            const last = ch === "all" ? "ebitda" : "cm1";
            return (
              <>
                <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
                  <StatTile tile={t("net_revenue")} hero compareLabel={cmpName} emptyCompare={empty} />
                  <StatTile tile={t("gross_margin")} compareLabel={cmpName} emptyCompare={empty} />
                  <StatTile tile={t("cm1_margin")} compareLabel={cmpName} emptyCompare={empty} />
                  <StatTile tile={t(last)} compareLabel={cmpName} emptyCompare={empty} />
                </div>
                <div className="grid gap-3 sm:gap-4 xl:grid-cols-12">
                  <Statement now={now} then={then} data={data} className="xl:col-span-7" />
                  <div className="grid content-start gap-3 sm:gap-4 xl:col-span-5">
                    <UnitEconomics now={now} then={then} data={data} />
                    <Load s={data.channels} title="Sales channels">
                      {(rows) => <Channels rows={rows} data={data} />}
                    </Load>
                    <Load s={data.checkout} title="Abandoned checkouts">
                      {(c) => <Checkouts now={c.now} then={c.then} data={data} tag={tag} />}
                    </Load>
                  </div>
                </div>
              </>
            );
          }}
        </Load>
      </Section>

      {pnl && (
        <Section title="Month by month">
          <div className="grid gap-3 sm:gap-4 lg:grid-cols-2">
            <Trend data={data} line="net_revenue" title="Net revenue by month" />
            <Trend data={data} line={ch === "all" ? "ebitda" : "cm1"} title={ch === "all" ? "EBITDA by month" : "CM1 by month"} />
          </div>
        </Section>
      )}

      {(data.costs || data.marketing) && (
        <Section title="Costs and marketing">
          <div className="grid gap-3 sm:gap-4 xl:grid-cols-12">
            <Load s={data.costs} title="Spending by category" className="xl:col-span-7">
              {({ now, then }) => {
                const prev = new Map((then ?? []).map((c) => [c.category_id, c.value]));
                const top = now.slice(0, 10);
                return (
                  <ChartCard title="Spending by category" sub={`${rangeLabel(data.range)}${noCompare(data, then)}`} tag={tag} className="xl:col-span-7"
                    table={{
                      columns: ["Category", "Spent", ...(then ? [cmpName ?? "Comparison"] : [])],
                      rows: now.map((c) => [c.label, money(c.value), ...(then ? [money(prev.get(c.category_id) ?? 0)] : [])]),
                    }}>
                    {top.length === 0 ? <p className="mt-4 text-sm text-fg3">No categorised costs in this period.</p> : (
                      <>
                        <HBars format={moneyShort} compareName={cmpName} higherIsBetter={false}
                          rows={top.map((c) => ({ id: c.category_id, label: c.label, value: c.value, compare: then ? prev.get(c.category_id) ?? 0 : null }))} />
                        <p className="mt-4 text-xs text-fg3">
                          Every categorised cost on the ledger{now.length > top.length ? `, largest 10 of ${now.length}` : ""}. It includes costs outside the P&amp;L lines, such as salaries and rent.
                        </p>
                      </>
                    )}
                  </ChartCard>
                );
              }}
            </Load>
            <div className="grid content-start gap-3 sm:gap-4 xl:col-span-5">
              <Load s={data.marketing} title="Marketing">
                {({ now, then }) => {
                  const prev = new Map((then ?? []).map((p) => [p.platform, p]));
                  return (
                    <ChartCard title="Marketing" sub={`Spend · ${rangeLabel(data.range)}${noCompare(data, then)}`} tag={tag}
                      table={{
                        columns: ["Platform", "Spend", "Attributed revenue", "ROAS", "New customers", "CAC"],
                        rows: now.map((p) => [PLATFORM[p.platform], money(p.spend), p.platform === "other" ? "—" : money(p.revenue),
                          p.platform === "other" ? "—" : `${p.roas.toFixed(2)}×`, p.platform === "other" ? "—" : String(p.new_customers),
                          p.platform === "other" ? "—" : money(p.cac)]),
                      }}>
                      <HBars format={moneyShort} compareName={cmpName} higherIsBetter={false}
                        rows={now.map((p) => ({
                          id: p.platform, label: PLATFORM[p.platform], value: p.spend,
                          compare: then ? prev.get(p.platform)?.spend ?? 0 : null,
                          note: p.platform === "other"
                            ? "Influencers, events and other spend added by hand"
                            : <>ROAS {p.roas.toFixed(2)}× · CAC {moneyShort(p.cac)} · {p.new_customers.toLocaleString("en-IN")} new customers</>,
                        }))} />
                    </ChartCard>
                  );
                }}
              </Load>
            </div>
          </div>
        </Section>
      )}

      {(data.couriers || data.cash) && (
        <Section title="Operations and cash">
          <div className="grid gap-3 sm:gap-4 xl:grid-cols-12">
            <Load s={data.couriers} title="Couriers" className="xl:col-span-7">
              {({ now, then }) => {
                const prev = new Map((then ?? []).map((c) => [c.courier, c]));
                const maxRto = Math.max(0.0001, ...now.map((c) => c.rto_rate));
                return (
                  <ChartCard title="Couriers" sub={`Shipments sent · ${rangeLabel(data.range)}${noCompare(data, then)}`} tag={tag} className="xl:col-span-7">
                    {now.length === 0 ? <p className="mt-4 text-sm text-fg3">No shipments in this period.</p> : (
                      <div className="thin-scroll relative mt-4 overflow-x-auto">
                        <table className="w-full min-w-[520px] text-sm tabular-nums">
                          <thead>
                            <tr className="text-left text-fg3">
                              <th className="py-2 pr-3 font-medium">Courier</th>
                              <th className="py-2 pr-3 text-right font-medium">Shipments</th>
                              <th className="py-2 pr-3 font-medium">Return to origin</th>
                              <th className="py-2 pr-3 text-right font-medium">Cost per shipment</th>
                              <th className="py-2 text-right font-medium">COD awaiting</th>
                            </tr>
                          </thead>
                          <tbody>
                            {now.map((c) => {
                              const p = prev.get(c.courier);
                              return (
                                <tr key={c.courier} className="border-t border-line">
                                  <td className="py-3 pr-3 font-medium">{COURIER(c.courier)}</td>
                                  <td className="py-3 pr-3 text-right">{c.shipments.toLocaleString("en-IN")}</td>
                                  <td className="py-3 pr-3">
                                    <div className="flex items-center gap-2.5">
                                      <span className="relative h-2 w-20 flex-none overflow-hidden rounded-full bg-sunken" aria-hidden="true">
                                        <span className="absolute inset-y-0 left-0 rounded-full bg-loss" style={{ width: `${(c.rto_rate / maxRto) * 100}%` }} />
                                      </span>
                                      <span>{percent(c.rto_rate)}</span>
                                      {p && <Delta now={c.rto_rate} then={p.rto_rate} higherIsBetter={false} points />}
                                    </div>
                                  </td>
                                  <td className="py-3 pr-3 text-right whitespace-nowrap">
                                    {money(c.cost_per_shipment)}
                                    {p && <div><Delta now={c.cost_per_shipment} then={p.cost_per_shipment} higherIsBetter={false} /></div>}
                                  </td>
                                  <td className="py-3 text-right">{moneyShort(c.cod_pending)}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                        <p className="mt-3 text-xs text-fg3">Cost per shipment is freight plus RTO charges. COD awaiting is cash couriers collected and have not yet paid out, as of the end of the period.</p>
                      </div>
                    )}
                  </ChartCard>
                );
              }}
            </Load>
            <Load s={data.cash} title="Net cash flow by month" className="xl:col-span-5">
              {(months) => (
                <ChartCard title="Net cash flow by month" sub={`Bank basis · ${rangeLabel(data.trend)}`} tag={tag} className="xl:col-span-5"
                  table={{
                    columns: ["Month", "Money in", "Money out", "Net"],
                    rows: months.map((m) => [monthLabel(m.month), money(m.cash_in), money(m.cash_out), money(m.value)]),
                  }}>
                  <MonthBars key={data.trend.from} data={months.map((m) => ({ month: m.month, value: m.value }))}
                    selected={data.range.to.slice(0, 8) + "01"} short={moneyShort} full={money} minHeight={170} />
                </ChartCard>
              )}
            </Load>
          </div>
        </Section>
      )}
    </div>
  );
}
