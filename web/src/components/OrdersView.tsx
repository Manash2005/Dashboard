"use client";

// The order list, like Shopify's: one row per order, tap one to see its items and amounts.
import { ChevronDown, Search } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { Card, Segmented } from "./kit";
import { stateName } from "./MisInsights";
import { moneyExact } from "@/lib/format";
import type { ListOrder, OrdersData } from "@/lib/orders";
import { CHANNELS, rangeLabel } from "@/lib/period";

const CHANNEL_NAME = Object.fromEntries(CHANNELS.map((c) => [c.id, c.label])) as Record<string, string>;
type Tone = "good" | "bad" | "plain" | "open";
const TONE: Record<Tone, string> = {
  good: "bg-gain-tint text-gain",
  bad: "bg-loss-tint text-loss",
  plain: "bg-sunken text-fg2",
  open: "bg-sunken text-fg1 ring-1 ring-inset ring-line",
};
const FULFILMENT: Record<string, [string, Tone]> = {
  placed: ["Unfulfilled", "open"], fulfilled: ["Fulfilled", "plain"], delivered: ["Delivered", "good"],
  cancelled: ["Cancelled", "plain"], rto: ["RTO", "bad"], returned: ["Returned", "bad"],
};
const DELIVERY: Record<string, string> = {
  created: "Label created", in_transit: "In transit", delivered: "Delivered", rto: "Returned to origin", lost: "Lost", cancelled: "Cancelled",
};
const PAYMENT: Record<string, string> = { prepaid: "Prepaid", cod: "Cash on delivery" };

const FILTERS = [
  { id: "all", label: "All" },
  { id: "placed", label: "Unfulfilled" },
  { id: "fulfilled", label: "Fulfilled" },
  { id: "delivered", label: "Delivered" },
  { id: "cancelled", label: "Cancelled" },
  { id: "returns", label: "Returned or RTO" },
] as const;
type StatusFilter = (typeof FILTERS)[number]["id"];
const PAGE = 50;

const when = (iso: string) => {
  const d = new Date(`${iso}:00+05:30`);
  return {
    day: d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }),
    time: d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }),
  };
};
const plural = (n: number, w: string) => `${n.toLocaleString("en-IN")} ${w}${n === 1 ? "" : "s"}`;

function Badge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${TONE[tone]}`}>{children}</span>;
}

function Fulfilment({ o }: { o: ListOrder }) {
  const [label, tone] = FULFILMENT[o.status] ?? [o.status, "plain"];
  return <Badge tone={tone}>{label}</Badge>;
}

function Payment({ o }: { o: ListOrder }) {
  const refunded = o.refunded ?? 0;
  return (
    <span className="flex flex-wrap gap-1">
      <Badge tone="plain">{o.payment_mode ? PAYMENT[o.payment_mode] ?? o.payment_mode : "Not known"}</Badge>
      {refunded > 0 && <Badge tone="bad">{refunded >= o.total ? "Refunded" : "Partly refunded"}</Badge>}
    </span>
  );
}

const itemsLabel = (o: ListOrder) =>
  o.items.length === 0 ? "No item details" : o.items.map((i) => `${i.title}${i.qty > 1 ? ` × ${i.qty}` : ""}`).join(", ");

/** The order opened: its items and how the total adds up, plus delivery. */
function Detail({ o }: { o: ListOrder }) {
  const rows: [string, string, boolean?][] = [
    ["Subtotal", moneyExact(o.subtotal)],
    ...(o.discount > 0 ? [[`Discount${o.discount_codes ? ` (${o.discount_codes})` : ""}`, `−${moneyExact(o.discount)}`] as [string, string]] : []),
    ["Shipping", o.shipping > 0 ? moneyExact(o.shipping) : "Free"],
    ["Total", moneyExact(o.total), true],
    ["GST included in the total", moneyExact(o.tax)],
    ...(o.refunded ? [["Refunded", `−${moneyExact(o.refunded)}`] as [string, string]] : []),
  ];
  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_20rem]">
      <div>
        <p className="text-xs font-medium uppercase tracking-[0.06em] text-fg3">{plural(o.item_count, "item")}</p>
        {o.items.length === 0 ? (
          <p className="mt-2 text-sm text-fg3">Shopify did not send the items of this order.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line">
            {o.items.map((i, n) => (
              <li key={n} className="flex items-start justify-between gap-4 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{i.title}</p>
                  {(i.variant || i.sku) && <p className="text-xs text-fg3">{[i.variant, i.sku && `SKU ${i.sku}`].filter(Boolean).join(" · ")}</p>}
                  {i.discount > 0 && <p className="text-xs text-fg3">Discount −{moneyExact(i.discount)}</p>}
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <p className="text-fg2">{i.price == null ? "—" : moneyExact(i.price)} × {i.qty}</p>
                  <p className="font-medium">{moneyExact(i.gross)}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="grid content-start gap-4">
        <dl className="grid gap-1.5 rounded-xl bg-sunken px-4 py-3 text-sm tabular-nums">
          {rows.map(([k, v, strong]) => (
            <div key={k} className={`flex justify-between gap-4 ${strong ? "border-t border-line pt-1.5 font-semibold" : ""} ${k.startsWith("GST") ? "text-xs text-fg3" : ""}`}>
              <dt>{k}</dt><dd className="whitespace-nowrap">{v}</dd>
            </div>
          ))}
        </dl>
        <dl className="grid gap-1 text-sm">
          {[
            ["Customer", o.customer === "new" ? "New customer" : o.customer === "returning" ? "Returning customer" : "Not known"],
            ["Channel", CHANNEL_NAME[o.channel] ?? o.channel],
            ["Courier", o.courier ? <span className="capitalize">{o.courier}</span> : "Not shipped"],
            ...(o.awb ? [["Tracking number", o.awb]] : []),
            ...(o.delivery_status ? [["Delivery", DELIVERY[o.delivery_status] ?? o.delivery_status]] : []),
            ...(o.ship_state ? [["Ships to", stateName(o.ship_state)]] : []),
          ].map(([k, v]) => (
            <div key={String(k)} className="flex justify-between gap-4"><dt className="text-fg3">{k}</dt><dd className="text-right break-all">{v}</dd></div>
          ))}
        </dl>
      </div>
    </div>
  );
}

export function OrdersView({ data }: { data: OrdersData }) {
  const [status, setStatus] = useState<StatusFilter>("all");
  const [payment, setPayment] = useState<"all" | "prepaid" | "cod">("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: data.orders.length, returns: 0 };
    for (const o of data.orders) {
      c[o.status] = (c[o.status] ?? 0) + 1;
      if (o.status === "rto" || o.status === "returned") c.returns += 1;
    }
    return c;
  }, [data.orders]);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return data.orders.filter((o) =>
      (status === "all" || (status === "returns" ? o.status === "rto" || o.status === "returned" : o.status === status)) &&
      (payment === "all" || o.payment_mode === payment) &&
      (!term || [o.order_name, o.discount_codes, o.awb, o.courier, ...o.items.flatMap((i) => [i.title, i.variant, i.sku])]
        .some((v) => v && v.toLowerCase().includes(term))));
  }, [data.orders, status, payment, q]);

  const toggle = (name: string) => setOpen((cur) => (cur === name ? null : name));
  const page = rows.slice(0, shown);

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-col gap-3">
        <Segmented label="Fulfilment status" value={status} onChange={(v) => { setStatus(v); setShown(PAGE); }}
          options={FILTERS.map((f) => ({ id: f.id, label: `${f.label} ${(counts[f.id] ?? 0).toLocaleString("en-IN")}` }))} />
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="relative min-w-0 flex-1 sm:max-w-sm">
            <span className="sr-only">Search orders</span>
            <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg3" />
            <input type="search" className="field w-full pl-9" placeholder="Search orders" title="Order number, product, SKU, discount code or tracking number"
              value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE); }} />
          </label>
          <select aria-label="Payment" className="field w-full cursor-pointer pr-9 sm:w-auto" value={payment}
            onChange={(e) => { setPayment(e.target.value as typeof payment); setShown(PAGE); }}>
            <option value="all">All payments</option>
            <option value="prepaid">Prepaid</option>
            <option value="cod">Cash on delivery</option>
          </select>
        </div>
      </div>

      <p className="mt-3 text-xs text-fg3">
        {plural(rows.length, "order")} · placed in {rangeLabel(data.range)} · {CHANNEL_NAME[data.channel]}
        {data.orders.length >= 2000 && " · showing the newest 2,000"}
      </p>

      {rows.length === 0 ? (
        <p className="mt-6 text-sm text-fg3">{data.orders.length === 0 ? `No orders in ${rangeLabel(data.range)}.` : "No orders match these filters."}</p>
      ) : (
        <>
          {/* Phones and tablets: one card per order. */}
          <ul className="mt-3 grid gap-2.5 xl:hidden">
            {page.map((o) => {
              const t = when(o.placed_at);
              const isOpen = open === o.order_name;
              return (
                <li key={o.order_name} className="rounded-xl bg-sunken">
                  <button type="button" aria-expanded={isOpen} onClick={() => toggle(o.order_name)}
                    className="block w-full cursor-pointer px-3.5 py-3 text-left text-sm">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="font-semibold">{o.order_name}</span>
                      <span className="font-semibold tabular-nums">{moneyExact(o.total)}</span>
                    </span>
                    <span className="mt-0.5 block text-xs text-fg2">{t.day}, {t.time} · {CHANNEL_NAME[o.channel] ?? o.channel}</span>
                    <span className="mt-2 flex flex-wrap gap-1"><Fulfilment o={o} /><Payment o={o} /></span>
                    <span className="mt-2 flex items-start justify-between gap-2">
                      <span className="line-clamp-2 text-fg1">{itemsLabel(o)}</span>
                      <ChevronDown aria-hidden className={`mt-0.5 size-4 shrink-0 text-fg3 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                    </span>
                  </button>
                  {isOpen && <div className="border-t border-line px-3.5 py-3"><Detail o={o} /></div>}
                </li>
              );
            })}
          </ul>

          {/* Wide screens: the table. */}
          <div className="thin-scroll mt-3 hidden overflow-x-auto xl:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-fg3">
                  {["Order", "Date", "Customer", "Channel", "Total", "Payment", "Fulfilment", "Items", "Delivery", ""].map((h, i) => (
                    <th key={i} className={`py-2 pr-3 font-medium whitespace-nowrap ${h === "Total" ? "text-right" : ""}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {page.map((o) => {
                  const t = when(o.placed_at);
                  const isOpen = open === o.order_name;
                  return (
                    <Fragment key={o.order_name}>
                      <tr onClick={() => toggle(o.order_name)}
                        className={`cursor-pointer border-b border-line align-top transition-colors hover:bg-sunken ${isOpen ? "bg-sunken" : ""}`}>
                        <td className="py-2.5 pr-3 font-semibold whitespace-nowrap">
                          <button type="button" aria-expanded={isOpen} className="cursor-pointer" onClick={(e) => { e.stopPropagation(); toggle(o.order_name); }}>
                            {o.order_name}
                          </button>
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">{t.day}<span className="block text-xs text-fg3">{t.time}</span></td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">{o.customer === "new" ? "New" : o.customer === "returning" ? "Returning" : "—"}</td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">{CHANNEL_NAME[o.channel] ?? o.channel}</td>
                        <td className="py-2.5 pr-3 text-right font-medium whitespace-nowrap tabular-nums">{moneyExact(o.total)}</td>
                        <td className="py-2.5 pr-3"><Payment o={o} /></td>
                        <td className="py-2.5 pr-3"><Fulfilment o={o} /></td>
                        <td className="max-w-[14rem] py-2.5 pr-3">
                          <span className="block whitespace-nowrap">{plural(o.item_count, "item")}</span>
                          <span className="line-clamp-1 text-xs text-fg3">{itemsLabel(o)}</span>
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          {o.delivery_status ? DELIVERY[o.delivery_status] ?? o.delivery_status : "—"}
                          {o.courier && <span className="block text-xs capitalize text-fg3">{o.courier}</span>}
                        </td>
                        <td className="py-2.5 text-fg3"><ChevronDown aria-hidden className={`size-4 transition-transform ${isOpen ? "rotate-180" : ""}`} /></td>
                      </tr>
                      {isOpen && (
                        <tr className="border-b border-line bg-sunken/50">
                          <td colSpan={10} className="px-3 py-4"><Detail o={o} /></td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {rows.length > shown && (
            <div className="mt-4 flex justify-center">
              <button type="button" className="btn-quiet btn-sm" onClick={() => setShown((s) => s + PAGE)}>
                Show {Math.min(PAGE, rows.length - shown)} more of {(rows.length - shown).toLocaleString("en-IN")}
              </button>
            </div>
          )}
          <p className="mt-4 text-xs text-fg3">
            Total = subtotal − discount + shipping, as Shopify shows it; GST is included. Customer names and addresses are not stored.
          </p>
        </>
      )}
    </Card>
  );
}
