"use client";

// More MIS cards from the order details: COD vs prepaid, couriers, new vs returning customers,
// shipping charged vs cost, discount codes, ad sources and refunds. Every figure comes from a
// metric in the database (see supabase/migrations/20261224000300_order_extras.sql): nothing is added up here.
import { useState } from "react";
import { dayLabel, moneyExact, moneyShort, percent } from "@/lib/format";
import type { ConversionDay, MisData, Settled } from "@/lib/mis";
import { CHANNELS, rangeLabel } from "@/lib/period";
import { Card } from "./kit";
import { ChartCard, DataTable, HBars } from "./viz";

const CHANNEL_NAME = Object.fromEntries(CHANNELS.map((c) => [c.id, c.label])) as Record<string, string>;
const MODE_NAME: Record<string, string> = { cod: "Cash on delivery", prepaid: "Prepaid", unknown: "Payment not known" };
const SEGMENT_NAME: Record<string, string> = { new: "New customers", returning: "Returning customers", unknown: "No customer on the order" };
const COURIER_NAME: Record<string, string> = { delhivery: "Delhivery", shadowfax: "Shadowfax", velocity: "Velocity", bluedart: "Blue Dart",
  dtdc: "DTDC", ekart: "Ekart", ats: "Amazon Shipping" };
const n = (v: number) => Math.round(v).toLocaleString("en-IN");
const pct = (v: number | null) => (v == null ? "—" : percent(v));
const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;

function Failed({ title, error }: { title: string; error: string }) {
  return <Card className="p-5 text-sm text-loss">Could not load {title}: {error}</Card>;
}
const Empty = ({ children }: { children: React.ReactNode }) => <p className="mt-4 text-sm text-fg3">{children}</p>;

function sub(data: MisData, what?: string) {
  return `${what ? `${what} · ` : ""}${rangeLabel(data.range)} · ${CHANNEL_NAME[data.channel]}`;
}

/** Cancel and return rates for cash on delivery against prepaid orders. */
function PaymentModes({ data }: { data: MisData }) {
  const s = data.paymentModes;
  if (s.error) return <Failed title="COD vs prepaid" error={s.error} />;
  const rows = s.data ?? [];
  return (
    <ChartCard title="Cash on delivery vs prepaid" sub={sub(data, "Orders placed")}
      table={{ columns: ["Payment", "Placed", "Kept", "Cancelled", "Cancel rate", "Returned or RTO", "Return rate", "Net revenue"],
        rows: rows.map((r) => [MODE_NAME[r.mode] ?? r.mode, n(r.placed), n(r.kept), n(r.cancelled), pct(r.cancel_rate),
          n(r.rto), pct(r.rto_rate), moneyExact(r.net)]) }}>
      {rows.length === 0 ? <Empty>No orders in {rangeLabel(data.range)}.</Empty> : (
        <>
          <p className="mt-4 text-xs font-medium uppercase tracking-[0.06em] text-fg3">Cancelled, of orders placed</p>
          <HBars format={(v) => percent(v)} higherIsBetter={false} tone="loss"
            rows={rows.map((r) => ({ id: `c-${r.mode}`, label: MODE_NAME[r.mode] ?? r.mode, value: r.cancel_rate ?? 0,
              note: `${n(r.cancelled)} of ${plural(r.placed, "order")}` }))} />
          <p className="mt-5 text-xs font-medium uppercase tracking-[0.06em] text-fg3">Returned or RTO, of orders shipped</p>
          <HBars format={(v) => percent(v)} higherIsBetter={false} tone="loss"
            rows={rows.map((r) => ({ id: `r-${r.mode}`, label: MODE_NAME[r.mode] ?? r.mode, value: r.rto_rate ?? 0,
              note: `${n(r.rto)} of ${plural(r.shipped, "shipped order")} · ${moneyShort(r.net)} net revenue kept` }))} />
        </>
      )}
    </ChartCard>
  );
}

const PARCELS = [
  { key: "delivered", label: "Delivered", fill: "bg-[var(--chart-1)]" },
  { key: "rto", label: "Returned (RTO)", fill: "bg-loss" },
  { key: "in_transit", label: "On the way", fill: "hatch" },
] as const;

/** Where each courier's parcels ended up, for the period's orders. Bars are sized by parcels. */
function Couriers({ data }: { data: MisData }) {
  const s = data.couriers;
  if (s.error) return <Failed title="couriers" error={s.error} />;
  const rows = s.data ?? [];
  const max = Math.max(1, ...rows.map((r) => r.shipments));
  return (
    <ChartCard title="Couriers" sub={sub(data, "Parcels")}
      table={{ columns: ["Courier", "Shipments", "Delivered", "RTO", "In transit", "RTO rate", "Freight and RTO charges"],
        rows: rows.map((r) => [COURIER_NAME[r.courier] ?? r.courier, n(r.shipments), n(r.delivered), n(r.rto), n(r.in_transit),
          pct(r.rto_rate), moneyExact(r.freight)]) }}>
      {rows.length === 0 ? <Empty>No shipments for orders in {rangeLabel(data.range)}.</Empty> : (
        <>
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg2" aria-hidden="true">
            {PARCELS.map((p) => (
              <li key={p.key} className="flex items-center gap-1.5"><span className={`h-2.5 w-2.5 rounded-full ${p.fill}`} />{p.label}</li>
            ))}
          </ul>
          <ul className="mt-4 grid gap-3.5">
            {rows.map((r) => (
              <li key={r.courier} className="grid gap-1.5">
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 font-medium break-words sm:truncate">{COURIER_NAME[r.courier] ?? r.courier}</span>
                  <span className="flex-none font-semibold tabular-nums">{r.rto_rate == null ? "—" : `${percent(r.rto_rate)} RTO`}</span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
                  <div className="flex h-full gap-0.5 overflow-hidden rounded-full" style={{ width: `${(r.shipments / max) * 100}%` }}>
                    {PARCELS.filter((p) => r[p.key] > 0).map((p) => <span key={p.key} className={p.fill} style={{ flexGrow: r[p.key], flexBasis: 0 }} />)}
                  </div>
                </div>
                <div className="text-xs text-fg3">
                  {plural(r.shipments, "shipment")} · {n(r.delivered)} delivered · {n(r.rto)} RTO{r.in_transit ? ` · ${n(r.in_transit)} on the way` : ""}
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-fg3">RTO rate: RTO ÷ (delivered + RTO). A dash means nothing has been delivered or returned yet.</p>
        </>
      )}
    </ChartCard>
  );
}

/** Net revenue from new and returning customers (kept orders). */
function Customers({ data }: { data: MisData }) {
  const s = data.customers;
  if (s.error) return <Failed title="customers" error={s.error} />;
  const rows = s.data ?? [];
  return (
    <ChartCard title="New vs returning customers" sub={sub(data, "Net revenue")}
      table={{ columns: ["Customers", "Orders", "People", "Net revenue", "Average order"],
        rows: rows.map((r) => [SEGMENT_NAME[r.segment] ?? r.segment, n(r.orders), r.segment === "unknown" ? "—" : n(r.customers),
          moneyExact(r.net), r.aov == null ? "—" : moneyExact(r.aov)]) }}>
      {rows.length === 0 ? <Empty>No kept orders in {rangeLabel(data.range)}.</Empty> : (
        <>
          <HBars format={moneyShort}
            rows={rows.map((r) => ({ id: r.segment, label: SEGMENT_NAME[r.segment] ?? r.segment, value: r.net,
              note: `${plural(r.orders, "order")}${r.segment === "unknown" ? "" : ` · ${plural(r.customers, "customer")}`}${r.aov == null ? "" : ` · ${moneyShort(r.aov)} average order`}` }))} />
          <p className="mt-3 text-xs text-fg3">
            New: the customer&apos;s first order in the store, from the store&apos;s full order history.
          </p>
        </>
      )}
    </ChartCard>
  );
}

/** Shipping charged to customers against what shipping cost. */
function Shipping({ data }: { data: MisData }) {
  const s = data.shipping;
  if (s.error) return <Failed title="shipping" error={s.error} />;
  const r = s.data;
  return (
    <ChartCard title="Shipping charged vs cost" sub={sub(data)}
      table={r ? { columns: ["Line", "Amount", "Count"], rows: [
        ["Charged to customers", moneyExact(r.charged), `${n(r.charged_orders)} of ${plural(r.kept_orders, "kept order")}`],
        ["Shipping cost (MIS)", moneyExact(r.cost), plural(r.cost_n, "entry", "entries")],
        ...(r.estimated_n ? [["Of which estimated", moneyExact(r.estimated), plural(r.estimated_n, "parcel")]] : []),
        ["Paid back by customers", pct(r.recovered), ""]] } : undefined}>
      {!r || (r.charged === 0 && r.cost === 0) ? <Empty>No shipping charged or paid in {rangeLabel(data.range)}.</Empty> : (
        <>
          <HBars format={moneyShort}
            rows={[{ id: "charged", label: "Charged to customers", value: r.charged, note: `On ${n(r.charged_orders)} of ${plural(r.kept_orders, "kept order")}` },
              { id: "cost", label: "Shipping cost", value: r.cost, note: "Courier freight, RTO charges and shipping expenses (MIS line)" }]} />
          <p className="mt-3 text-sm">
            Customers paid back <span className="font-semibold">{pct(r.recovered)}</span> of the shipping cost.
          </p>
          {r.estimated_n > 0 && (
            <p className="mt-1 text-xs text-fg3">
              {moneyShort(r.estimated)} of the cost is an estimate: the price quoted for {plural(r.estimated_n, "parcel")} whose courier does not share its charges.
            </p>
          )}
          <p className="mt-1 text-xs text-fg3">Shipping charged is not part of Gross Sales or net revenue in the MIS.</p>
        </>
      )}
    </ChartCard>
  );
}

/** Discount per code on kept orders. */
function DiscountCodes({ data }: { data: MisData }) {
  const s = data.discountCodes;
  if (s.error) return <Failed title="discount codes" error={s.error} />;
  const rows = s.data ?? [];
  return (
    <ChartCard title="Discount codes" sub={sub(data, "Discount given")}
      table={{ columns: ["Code", "Orders", "Discount", "Net revenue"],
        rows: rows.map((r) => [r.code, n(r.orders), moneyExact(r.discount), moneyExact(r.net)]) }}>
      {rows.length === 0 ? <Empty>No discount codes on kept orders in {rangeLabel(data.range)}, or these orders have not been synced since codes were read.</Empty> : (
        <>
          <HBars format={moneyShort} higherIsBetter={false}
            rows={rows.slice(0, 8).map((r) => ({ id: r.code, label: r.code, value: r.discount,
              note: `${plural(r.orders, "order")} · ${moneyShort(r.net)} net revenue` }))} />
          {rows.length > 8 && <p className="mt-3 text-xs text-fg3">{rows.length - 8} more in Show table.</p>}
          <p className="mt-3 text-xs text-fg3">An order with two codes counts half its discount to each.</p>
        </>
      )}
    </ChartCard>
  );
}

const sourceLabel = (source: string, medium: string | null) =>
  `${source === "unknown" ? "No ad source" : source}${medium ? ` · ${medium}` : ""}`;

/** Net revenue per ad source, from the checkout's utm fields. */
function AdSources({ data }: { data: MisData }) {
  const s = data.adSources;
  if (s.error) return <Failed title="ad sources" error={s.error} />;
  const rows = s.data ?? [];
  return (
    <ChartCard title="Ad sources" sub={sub(data, "Net revenue")}
      table={{ columns: ["Source", "Orders placed", "Kept", "Net revenue"],
        rows: rows.map((r) => [sourceLabel(r.source, r.medium), n(r.placed), n(r.kept), moneyExact(r.net)]) }}>
      {rows.length === 0 ? <Empty>No orders in {rangeLabel(data.range)}.</Empty> : (
        <>
          <HBars format={moneyShort}
            rows={rows.slice(0, 8).map((r) => ({ id: `${r.source}-${r.medium}`, label: sourceLabel(r.source, r.medium), value: r.net,
              note: `${n(r.kept)} of ${plural(r.placed, "order")} kept` }))} />
          {rows.length > 8 && <p className="mt-3 text-xs text-fg3">{rows.length - 8} more in Show table.</p>}
          <p className="mt-3 text-xs text-fg3">
            From the utm fields the checkout (Razorpay Magic Checkout) writes on each order, else Shopify&apos;s visit data.
            No ad source: neither was on the order, or it has not been synced since.
          </p>
        </>
      )}
    </ChartCard>
  );
}

/** Refunds: partial refunds on kept orders are not taken off net revenue. */
function Refunds({ data }: { data: MisData }) {
  const s = data.refunds;
  if (s.error) return <Failed title="refunds" error={s.error} />;
  const rows = s.data ?? [];
  const partial = rows.find((r) => r.kind === "partial");
  const full = rows.find((r) => r.kind === "returned_cancelled");
  return (
    <ChartCard title="Refunds" sub={sub(data, "On orders placed")}
      table={{ columns: ["On", "Orders", "Refunds", "Amount", "Units"],
        rows: rows.map((r) => [r.kind === "partial" ? "On kept orders (partial)" : "On cancelled or returned orders", n(r.orders), n(r.refunds),
          moneyExact(r.amount), n(r.units)]) }}>
      {rows.length === 0 ? <Empty>No refunds on orders placed in {rangeLabel(data.range)}, or these orders have not been synced since refunds were read.</Empty> : (
        <>
          <HBars format={moneyShort} higherIsBetter={false}
            rows={[
              ...(partial ? [{ id: "partial", label: "Partial refunds on kept orders", value: partial.amount, note: plural(partial.orders, "order") }] : []),
              ...(full ? [{ id: "full", label: "On cancelled or returned orders", value: full.amount, note: plural(full.orders, "order") }] : []),
            ]} />
          <p className={`mt-3 text-xs ${partial ? "text-attention" : "text-fg3"}`}>
            {partial
              ? `Partial refunds (${moneyExact(partial.amount)}) are not taken off net revenue in the MIS yet: the order still counts in full.`
              : "No partial refunds: every refund here is on an order the MIS already leaves out."}
            {" "}Refund amounts can include shipping and GST.
          </p>
        </>
      )}
    </ChartCard>
  );
}

const STATE_NAME: Record<string, string> = {
  AN: "Andaman & Nicobar", AP: "Andhra Pradesh", AR: "Arunachal Pradesh", AS: "Assam", BR: "Bihar", CH: "Chandigarh",
  CT: "Chhattisgarh", CG: "Chhattisgarh", DN: "Dadra & Nagar Haveli", DD: "Daman & Diu", DL: "Delhi", GA: "Goa", GJ: "Gujarat",
  HR: "Haryana", HP: "Himachal Pradesh", JK: "Jammu & Kashmir", JH: "Jharkhand", KA: "Karnataka", KL: "Kerala", LA: "Ladakh",
  LD: "Lakshadweep", MP: "Madhya Pradesh", MH: "Maharashtra", MN: "Manipur", ML: "Meghalaya", MZ: "Mizoram", NL: "Nagaland",
  OR: "Odisha", OD: "Odisha", PY: "Puducherry", PB: "Punjab", RJ: "Rajasthan", SK: "Sikkim", TN: "Tamil Nadu", TS: "Telangana",
  TG: "Telangana", TR: "Tripura", UP: "Uttar Pradesh", UK: "Uttarakhand", UT: "Uttarakhand", WB: "West Bengal",
};
export const stateName = (code: string | null) => (!code || code === "unknown" ? "No shipping region" : STATE_NAME[code] ?? code);

/** Net revenue and RTO rate per shipping state; Show table adds the pincodes with returns. */
function Regions({ data }: { data: MisData }) {
  const s = data.regions;
  if (s.error) return <Failed title="regions" error={s.error} />;
  const rows = s.data ?? [];
  const pins = data.pincodes.data ?? [];
  const known = rows.filter((r) => r.state !== "unknown");
  const unknown = rows.find((r) => r.state === "unknown");
  const tableView = (
    <>
      <DataTable table={{ columns: ["State", "Placed", "Kept", "Cancelled", "Returned or RTO", "RTO rate", "Net revenue"],
        rows: rows.map((r) => [stateName(r.state), n(r.placed), n(r.kept), n(r.cancelled), n(r.rto), pct(r.rto_rate), moneyExact(r.net)]) }} />
      <p className="mt-5 text-xs font-medium uppercase tracking-[0.06em] text-fg3">Pincodes with returns or RTO</p>
      {pins.length === 0 ? <Empty>No pincode has a return or RTO in {rangeLabel(data.range)}.</Empty> : (
        <DataTable table={{ columns: ["Pincode", "State", "Shipped", "Returned or RTO", "RTO rate"],
          rows: pins.map((p) => [p.pincode, stateName(p.state), n(p.shipped), n(p.rto), pct(p.rto_rate)]) }} />
      )}
    </>
  );
  return (
    <ChartCard title="Orders by state" sub={sub(data, "Net revenue")} tableView={tableView}>
      {known.length === 0 ? (
        <Empty>No shipping regions for orders in {rangeLabel(data.range)} yet: they show for orders synced from now on.</Empty>
      ) : (
        <>
          <HBars format={moneyShort}
            rows={known.slice(0, 8).map((r) => ({ id: r.state, label: stateName(r.state), value: r.net,
              note: `${plural(r.placed, "order")} · ${r.rto_rate == null ? "nothing shipped yet" : `${percent(r.rto_rate)} returned or RTO`}` }))} />
          {known.length > 8 && <p className="mt-3 text-xs text-fg3">{known.length - 8} more states in Show table, with the pincodes that had returns.</p>}
          {unknown && unknown.placed > 0 && (
            <p className="mt-3 text-xs text-fg3">
              {plural(unknown.placed, "order")} with no shipping region (pickup, in-store or not synced since): {moneyShort(unknown.net)} net revenue.
            </p>
          )}
          <p className="mt-1 text-xs text-fg3">Only the state and pincode of the shipping address are read, never names or street addresses.</p>
        </>
      )}
    </ChartCard>
  );
}

/** Sessions per day as thin columns; hovering, focusing or tapping a day shows its figures below. */
function DayBars({ days }: { days: ConversionDay[] }) {
  const [sel, setSel] = useState(days.length - 1);
  const max = Math.max(1, ...days.map((d) => d.sessions));
  const cur = days[Math.min(sel, days.length - 1)];
  const step = Math.max(1, Math.ceil(days.length / 6));
  return (
    <div className="mt-5">
      <ol className="flex h-36 items-end gap-[2px]" aria-label="Sessions per day">
        {days.map((d, i) => (
          <li key={d.day} className="relative flex h-full min-w-0 flex-1 items-end">
            <button type="button" aria-pressed={i === sel}
              aria-label={`${dayLabel(d.day)}: ${plural(d.sessions, "session")}, ${plural(d.store_orders, "order")}`}
              onPointerEnter={() => setSel(i)} onFocus={() => setSel(i)} onClick={() => setSel(i)}
              className="absolute inset-0 -mx-[1px] cursor-pointer" />
            <span aria-hidden="true"
              className={`pointer-events-none w-full rounded-t-[3px] transition-colors ${i === sel
                ? "bg-primary-strong dark:bg-[var(--forest-400)]" : "bg-[var(--chart-1)] opacity-80"}`}
              style={{ height: d.sessions ? `max(3px, ${(d.sessions / max) * 100}%)` : "2px" }} />
          </li>
        ))}
      </ol>
      <ol aria-hidden="true" className="mt-2 flex gap-[2px] text-[12px] text-fg3">
        {days.map((d, i) => (
          <li key={d.day} className="min-w-0 flex-1 overflow-visible whitespace-nowrap">
            {i % step === 0 ? dayLabel(d.day).slice(0, 6) : ""}
          </li>
        ))}
      </ol>
      {cur && (
        <p className="mt-3 text-[13px] text-fg2" aria-live="polite">
          <span className="font-semibold text-fg1">{dayLabel(cur.day)}</span> · {plural(cur.sessions, "session")}
          {" "}· {plural(cur.store_orders, "order")} · {pct(cur.order_rate)} converted
        </p>
      )}
    </div>
  );
}

/** Online store visits and how many became orders. */
function Conversion({ data }: { data: MisData }) {
  const s = data.conversion;
  if (s.error) return <Failed title="store conversion" error={s.error} />;
  if (data.conversionDaily.error) return <Failed title="store conversion" error={data.conversionDaily.error} />;
  const r = s.data;
  const days = data.conversionDaily.data ?? [];
  const otherChannel = data.channel !== "all" && data.channel !== "shopify";
  const tile = (label: string, value: string, note: string, strong = false) => (
    <div className="min-w-0">
      <p className="text-xs font-medium uppercase tracking-[0.06em] text-fg3">{label}</p>
      <p className={`mt-1 tabular-nums ${strong ? "text-3xl font-semibold" : "text-xl font-semibold"}`}>{value}</p>
      <p className="mt-0.5 text-[13px] text-fg3">{note}</p>
    </div>
  );
  return (
    <ChartCard className="lg:col-span-2" title="Store visits and conversion"
      sub={sub(data, "Online store")} tag={otherChannel ? "Online store only" : undefined}
      table={days.length ? { columns: ["Day", "Sessions", "Added to cart", "Reached checkout", "Completed Shopify checkout", "Orders", "Conversion"],
        rows: days.map((d) => [dayLabel(d.day), n(d.sessions), n(d.cart_sessions), n(d.checkout_sessions), n(d.completed_sessions),
          n(d.store_orders), pct(d.order_rate)]) } : undefined}>
      {otherChannel ? <Empty>Store visits are counted for the Shopify online store only.</Empty>
        : !r || r.days === 0 ? <Empty>No store visits from Shopify for {rangeLabel(data.range)} yet.</Empty> : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
            {tile("Conversion rate", pct(r.order_rate), `${plural(r.store_orders, "order")} from ${plural(r.sessions, "session")}`, true)}
            {tile("Sessions", n(r.sessions), `${plural(r.days, "day")} with data`)}
            {tile("Added to cart", pct(r.cart_rate), plural(r.cart_sessions, "session"))}
            {tile("Reached checkout", pct(r.checkout_rate), plural(r.checkout_sessions, "session"))}
          </div>
          <DayBars days={days} />
          <p className="mt-3 text-xs text-fg3">
            Conversion rate: storefront orders ÷ online store sessions. Draft orders, quick sales and POS are not counted.
            Shopify&apos;s own rate ({pct(r.completed_rate)}) counts only checkouts finished on Shopify&apos;s checkout page,
            so it misses orders placed through a checkout app such as Razorpay Magic Checkout.
            {r.unknown_orders > 0 && ` ${plural(r.unknown_orders, "order")} on these days ${r.unknown_orders === 1 ? "has" : "have"} no source yet and ${r.unknown_orders === 1 ? "is" : "are"} left out until the next full sync.`}
          </p>
        </>
      )}
    </ChartCard>
  );
}

const loaded = (s: Settled<unknown>) => s.data !== undefined || s.error !== undefined;

export function MisInsights({ data }: { data: MisData }) {
  if (data.noSales) return null;
  const all = [data.paymentModes, data.couriers, data.customers, data.shipping, data.discountCodes, data.adSources, data.refunds];
  if (!all.some(loaded)) return null;
  return (
    <div className="grid gap-3 sm:gap-4 lg:grid-cols-2">
      <Conversion data={data} />
      <PaymentModes data={data} />
      <Couriers data={data} />
      <Customers data={data} />
      <Shipping data={data} />
      <Regions data={data} />
      <AdSources data={data} />
      <DiscountCodes data={data} />
      <Refunds data={data} />
    </div>
  );
}
