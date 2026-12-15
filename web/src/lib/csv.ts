/**
 * What kind of export a CSV is, from its header row, so the founder does not have to say.
 * The sync worker reads the file with the matching connector (api/app/connectors) and checks it
 * again; this only picks the default in the upload dialog and stops obviously wrong files early.
 */

export type FileKind = "shopify_orders" | "razorpay_settlements" | "courier_report";

export const FILE_KINDS: { id: FileKind; label: string; hint: string; permission: string }[] = [
  {
    id: "shopify_orders", label: "Shopify orders export", permission: "sales.write",
    hint: "Shopify admin › Orders › Export, as a plain CSV. Orders Founder OS already has are skipped.",
  },
  {
    id: "razorpay_settlements", label: "Razorpay settlements report", permission: "finance.write",
    hint: "Razorpay dashboard › Reports › Settlements. Books each settlement's fees; settlements already synced are skipped.",
  },
  {
    id: "courier_report", label: "Courier report (freight, RTO, COD)", permission: "logistics.write",
    hint: "Your courier's shipment, freight or COD remittance report. Needs an AWB column. Each AWB is stored once.",
  },
];

export const COURIERS = [
  { id: "velocity", label: "Velocity" },
  { id: "delhivery", label: "Delhivery" },
  { id: "shadowfax", label: "Shadowfax" },
  { id: "other", label: "Another courier" },
];

export const MAX_BYTES = 25 * 1024 * 1024;

/** The first row of a CSV, split on commas outside quotes, lower-cased and trimmed. */
export function headerOf(text: string): string[] {
  const line = text.replace(/^﻿/, "").split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted;
    } else if (ch === "," && !quoted) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out.map((h) => h.trim().toLowerCase().replace(/\s+/g, " "));
}

const AWB = ["awb", "awb number", "awb no", "awb no.", "waybill", "tracking number", "tracking id"];

export type Detected =
  | { kind: FileKind }
  | { kind: null; reason: string };

export function detectKind(text: string): Detected {
  const h = new Set(headerOf(text));
  const has = (...names: string[]) => names.every((n) => h.has(n));
  if (has("name", "created at") && (h.has("financial status") || h.has("lineitem name"))) return { kind: "shopify_orders" };
  if (h.has("settlement_id") || h.has("settlement id") || has("id", "utr", "fees", "amount")) return { kind: "razorpay_settlements" };
  if (AWB.some((n) => h.has(n))) return { kind: "courier_report" };
  if (has("handle", "title")) return { kind: null, reason: "This looks like a Shopify products export. Founder OS reads the orders export." };
  if (has("first name", "last name") || h.has("accepts email marketing")) {
    return { kind: null, reason: "This looks like a customers export. Founder OS does not need customer details." };
  }
  if (h.has("payment_id") || (h.has("id") && h.has("method") && h.has("order_id"))) {
    return { kind: null, reason: "This looks like a Razorpay payments report. Upload the settlements report instead." };
  }
  return { kind: null, reason: "Founder OS could not tell what this file is. Choose what it is below." };
}

/** Lines after the header that hold something (a Shopify export has one per line item). */
export function rowCount(text: string): number {
  return Math.max(0, text.split(/\r?\n/).filter((l) => l.trim() !== "").length - 1);
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type UploadStats = Partial<Record<
  "rows" | "orders_new" | "orders_updated" | "orders_skipped_existing" | "shipments_new" | "shipments_updated"
  | "transactions_new" | "transactions_updated" | "transactions_unchanged" | "transactions_skipped_existing"
  | "transactions_skipped_deleted", number>>;

/** "38 orders added · 12 already in Founder OS, skipped" */
export function describeStats(s: UploadStats | null | undefined): string {
  if (!s) return "";
  const n = (k: keyof UploadStats) => s[k] ?? 0;
  const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString("en-IN")} ${count === 1 ? one : many}`;
  const parts: string[] = [];
  if (n("orders_new")) parts.push(`${plural(n("orders_new"), "order")} added`);
  if (n("orders_updated")) parts.push(`${plural(n("orders_updated"), "uploaded order")} updated`);
  if (n("transactions_new")) parts.push(`${plural(n("transactions_new"), "ledger line")} added`);
  if (n("transactions_updated")) parts.push(`${plural(n("transactions_updated"), "ledger line")} updated`);
  if (n("shipments_new")) parts.push(`${plural(n("shipments_new"), "shipment")} added`);
  if (n("shipments_updated")) parts.push(`${plural(n("shipments_updated"), "shipment")} updated`);
  const skipped = n("orders_skipped_existing") + n("transactions_skipped_existing") + n("transactions_unchanged");
  if (skipped) parts.push(`${skipped.toLocaleString("en-IN")} already in Founder OS, skipped`);
  if (n("transactions_skipped_deleted")) parts.push(`${n("transactions_skipped_deleted")} you deleted before, left out`);
  return parts.join(" · ") || "Nothing new in this file";
}
