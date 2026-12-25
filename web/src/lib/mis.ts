// Loads the MIS page. Every figure comes from the "mis" metrics in the database
// (private.mis): nothing is added up here.
import { type Channel, type Filters, type Range, comparisonRange, resolveRange, trendRange } from "./period";
import { supabase } from "./supabase";

export type Line = { value: number | null; n: number };
export type MisLines = Record<string, Line>;
export type BreakdownRow = { line: string; category_id: string; label: string; value: number; n: number };
export type EventRow = { event: string; value: number; n: number };
/** One product in the period (kept orders). cogs, gross_profit and margin are null when any unit has no Shopify cost. */
export type ProductRow = {
  product_key: string; title: string; units: number; net: number;
  cogs: number | null; gross_profit: number | null; margin: number | null; units_no_cost: number; orders: number;
};
/** One order in the period. kept: counts in the MIS (not cancelled, RTO or returned). */
export type OrderRow = {
  order_name: string; placed_on: string; channel: string; status: string; payment_mode: string | null; kept: boolean;
  products: string | null; units: number | null; net: number; cogs: number | null; gross_profit: number | null; margin: number | null;
  /** new / returning (null: no customer); couriers, codes and ad source as text; refunded and shipping charged in paise. */
  customer: string | null; couriers: string | null; discount_codes: string | null; ad_source: string | null;
  refunded: number | null; shipping_charged: number | null;
};
/** COD vs prepaid; rates are null with nothing to divide by. */
export type PaymentModeRow = { mode: string; placed: number; kept: number; cancelled: number; rto: number; shipped: number;
  net: number; cancel_rate: number | null; rto_rate: number | null };
export type CourierRow = { courier: string; shipments: number; delivered: number; rto: number; in_transit: number;
  rto_rate: number | null; freight: number };
export type CustomerRow = { segment: string; orders: number; customers: number; net: number; aov: number | null };
export type ShippingRow = { charged: number; charged_orders: number; kept_orders: number; cost: number; cost_n: number; recovered: number | null;
  /** the part of cost that is a courier's quoted price */
  estimated: number; estimated_n: number };
export type ProductReturnRow = { product_key: string; title: string; units: number; units_shipped: number; units_returned: number;
  units_cancelled: number; return_rate: number | null };
export type RefundRow = { kind: string; orders: number; refunds: number; amount: number; units: number };
export type DiscountCodeRow = { code: string; orders: number; discount: number; net: number };
export type AdSourceRow = { source: string; medium: string | null; placed: number; kept: number; net: number };
/** Per shipping state (province code; "unknown" = no region stored). */
export type RegionRow = { state: string; country: string | null; placed: number; kept: number; cancelled: number; rto: number;
  shipped: number; rto_rate: number | null; net: number };
export type PincodeRow = { pincode: string; state: string | null; shipped: number; rto: number; rto_rate: number | null };
/** How much of the period's net revenue the products explain. net_revenue = net_by_product + net_without_lines + order_level. */
export type ProductCoverage = {
  kept_orders: number; orders_with_lines: number; net_revenue: number; net_by_product: number;
  /** Net revenue of kept orders with no product details. */
  net_without_lines: number;
  /** On orders with product details, order net less its products' (GST or discounts on shipping); can be negative. */
  order_level: number;
};
export type SourceRow = { id: string; kind: string; display_name: string; status: string; last_synced_at: string | null };
export type Settled<T> = { data?: T; error?: string };

/** Online store sessions (Shopify analytics) and storefront orders on those days; rates are null with no sessions. */
export type ConversionRow = { days: number; sessions: number; cart_sessions: number; checkout_sessions: number;
  completed_sessions: number; store_orders: number; unknown_orders: number; order_rate: number | null;
  cart_rate: number | null; checkout_rate: number | null; completed_rate: number | null };
export type ConversionDay = { day: string; sessions: number; cart_sessions: number; checkout_sessions: number;
  completed_sessions: number; store_orders: number; unknown_orders: number; order_rate: number | null };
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
  products: Settled<ProductRow[]>;
  coverage: Settled<ProductCoverage | null>;
  orders: Settled<OrderRow[]>;
  paymentModes: Settled<PaymentModeRow[]>;
  couriers: Settled<CourierRow[]>;
  customers: Settled<CustomerRow[]>;
  shipping: Settled<ShippingRow | null>;
  productReturns: Settled<ProductReturnRow[]>;
  refunds: Settled<RefundRow[]>;
  discountCodes: Settled<DiscountCodeRow[]>;
  adSources: Settled<AdSourceRow[]>;
  regions: Settled<RegionRow[]>;
  pincodes: Settled<PincodeRow[]>;
  conversion: Settled<ConversionRow | null>;
  conversionDaily: Settled<ConversionDay[]>;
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
/** A metric's rows with these fields as numbers (null stays null) and the rest as text. */
function typed<T>(rows: Record<string, unknown>[], nums: string[]): T[] {
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) =>
    [k, nums.includes(k) ? toNum(v) : v == null ? null : String(v)])) as T);
}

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
  const [now, then, channels, monthly, breakdown, events, products, coverage, orders, sources,
    paymentModes, couriers, customers, shipping, productReturns, refunds, discountCodes, adSources, regions, pincodes,
    conversion, conversionDaily] = await Promise.all([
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
    settle(run<Record<string, unknown>>(ws, "mis_products", range, ch).then((rows) => rows.map((r) => ({
      product_key: String(r.product_key), title: String(r.title), units: Number(r.units), net: Number(r.net),
      cogs: toNum(r.cogs), gross_profit: toNum(r.gross_profit), margin: toNum(r.margin),
      units_no_cost: Number(r.units_no_cost ?? 0), orders: Number(r.orders ?? 0),
    })))),
    settle(run<Record<string, unknown>>(ws, "mis_product_coverage", range, ch).then(([r]) => r ? {
      kept_orders: Number(r.kept_orders), orders_with_lines: Number(r.orders_with_lines), net_revenue: Number(r.net_revenue),
      net_by_product: Number(r.net_by_product), net_without_lines: Number(r.net_without_lines), order_level: Number(r.order_level),
    } : null)),
    settle(run<Record<string, unknown>>(ws, "mis_orders", range, ch).then((rows) => rows.map((r) => ({
      order_name: String(r.order_name), placed_on: String(r.placed_on), channel: String(r.channel), status: String(r.status),
      payment_mode: r.payment_mode == null ? null : String(r.payment_mode), kept: Boolean(r.kept),
      products: r.products == null ? null : String(r.products), units: toNum(r.units), net: Number(r.net),
      cogs: toNum(r.cogs), gross_profit: toNum(r.gross_profit), margin: toNum(r.margin),
      customer: r.customer == null ? null : String(r.customer), couriers: r.couriers == null ? null : String(r.couriers),
      discount_codes: r.discount_codes == null ? null : String(r.discount_codes), ad_source: r.ad_source == null ? null : String(r.ad_source),
      refunded: toNum(r.refunded), shipping_charged: toNum(r.shipping_charged),
    })))),
    settle((async () => {
      const { data, error } = await supabase().from("sources").select("id, kind, display_name, status, last_synced_at").eq("workspace_id", ws).order("kind");
      if (error) throw new Error(error.message);
      return data as SourceRow[];
    })()),
    settle(run<Record<string, unknown>>(ws, "mis_payment_modes", range, ch).then((r) =>
      typed<PaymentModeRow>(r, ["placed", "kept", "cancelled", "rto", "shipped", "net", "cancel_rate", "rto_rate"]))),
    settle(run<Record<string, unknown>>(ws, "mis_couriers", range, ch).then((r) =>
      typed<CourierRow>(r, ["shipments", "delivered", "rto", "in_transit", "rto_rate", "freight"]))),
    settle(run<Record<string, unknown>>(ws, "mis_customers", range, ch).then((r) =>
      typed<CustomerRow>(r, ["orders", "customers", "net", "aov"]))),
    settle(Promise.all([run<Record<string, unknown>>(ws, "mis_shipping", range, ch), run<Record<string, unknown>>(ws, "shipping_estimated", range, ch)])
      .then(([r, e]) => {
        const row = typed<ShippingRow>(r, ["charged", "charged_orders", "kept_orders", "cost", "cost_n", "recovered"])[0];
        return row ? { ...row, estimated: Number(e[0]?.value ?? 0), estimated_n: Number(e[0]?.n ?? 0) } : null;
      })),
    settle(run<Record<string, unknown>>(ws, "mis_product_returns", range, ch).then((r) =>
      typed<ProductReturnRow>(r, ["units", "units_shipped", "units_returned", "units_cancelled", "return_rate"]))),
    settle(run<Record<string, unknown>>(ws, "mis_refunds", range, ch).then((r) =>
      typed<RefundRow>(r, ["orders", "refunds", "amount", "units"]))),
    settle(run<Record<string, unknown>>(ws, "mis_discount_codes", range, ch).then((r) =>
      typed<DiscountCodeRow>(r, ["orders", "discount", "net"]))),
    settle(run<Record<string, unknown>>(ws, "mis_ad_sources", range, ch).then((r) =>
      typed<AdSourceRow>(r, ["placed", "kept", "net"]))),
    settle(run<Record<string, unknown>>(ws, "mis_regions", range, ch).then((r) =>
      typed<RegionRow>(r, ["placed", "kept", "cancelled", "rto", "shipped", "rto_rate", "net"]))),
    settle(run<Record<string, unknown>>(ws, "mis_pincodes", range, ch).then((r) =>
      typed<PincodeRow>(r, ["shipped", "rto", "rto_rate"]))),
    settle(run<Record<string, unknown>>(ws, "mis_conversion", range, ch).then((r) =>
      typed<ConversionRow>(r, ["days", "sessions", "cart_sessions", "checkout_sessions", "completed_sessions", "store_orders",
        "unknown_orders", "order_rate", "cart_rate", "checkout_rate", "completed_rate"])[0] ?? null)),
    settle(run<Record<string, unknown>>(ws, "mis_conversion_daily", range, ch).then((r) =>
      typed<ConversionDay>(r, ["sessions", "cart_sessions", "checkout_sessions", "completed_sessions", "store_orders",
        "unknown_orders", "order_rate"]))),
  ]);
  // Orders exist, or a store has synced: a zero is a real zero. Otherwise sales are unknown, not zero.
  const anyOrders = (now.data?.orders_placed?.n ?? 0) > 0 || (then?.orders_placed?.n ?? 0) > 0;
  const stores = (sources.data ?? []).filter((s) => s.kind === "shopify");
  const synced = stores.some((s) => s.last_synced_at);
  const noSales = anyOrders || synced || sources.error ? null
    : stores.length ? "Shopify has not synced yet" : "Connect Shopify to see sales";
  return { range, comp, channel: ch, now, then: then && !misEmpty(then) ? then : null, channels, monthly, breakdown, events, products, coverage, orders, sources, noSales,
    paymentModes, couriers, customers, shipping, productReturns, refunds, discountCodes, adSources, regions, pincodes,
    conversion, conversionDaily };
}
