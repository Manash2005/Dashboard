import { type Filters, type Range, resolveRange } from "./period";
import { supabase } from "./supabase";

/** One product on an order, as ordered. price is per unit; gross = price × qty, before discounts. */
export type OrderItem = { title: string; variant: string | null; sku: string | null; qty: number; price: number | null;
  gross: number; discount: number };

/** One order, as the orders_list metric returns it. Money in paise. */
export type ListOrder = {
  order_name: string; placed_at: string; channel: string; status: string; payment_mode: string | null; customer: string | null;
  subtotal: number; discount: number; shipping: number; tax: number; total: number; refunded: number | null;
  item_count: number; items: OrderItem[]; discount_codes: string | null; courier: string | null; awb: string | null;
  delivery_status: string | null; ship_state: string | null;
};

export type OrdersData = { range: Range; channel: Filters["channel"]; orders: ListOrder[] };

const NUMS = ["subtotal", "discount", "shipping", "tax", "total", "item_count"] as const;

export async function loadOrders(ws: string, f: Filters): Promise<OrdersData> {
  const range = resolveRange(f);
  const { data, error } = await supabase().rpc("run_metric", {
    p_workspace_id: ws, p_key: "orders_list", p_from: range.from, p_to: range.to, p_channel: f.channel === "all" ? null : f.channel,
  });
  if (error) throw new Error(error.message);
  const orders = ((data ?? []) as Record<string, unknown>[]).map((r) => {
    const o = { ...r } as Record<string, unknown>;
    for (const k of NUMS) o[k] = Number(r[k] ?? 0);
    o.refunded = r.refunded == null ? null : Number(r.refunded);
    o.items = ((r.items as Record<string, unknown>[] | null) ?? []).map((i) => ({
      title: String(i.title ?? ""), variant: i.variant == null ? null : String(i.variant), sku: i.sku == null ? null : String(i.sku),
      qty: Number(i.qty ?? 0), price: i.price == null ? null : Number(i.price), gross: Number(i.gross ?? 0), discount: Number(i.discount ?? 0),
    }));
    return o as unknown as ListOrder;
  });
  return { range, channel: f.channel, orders };
}
