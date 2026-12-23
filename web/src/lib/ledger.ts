// Writes to the ledger from the app: the expense form, edits and deletes.
// RLS lets only members with finance.write do these; a database trigger
// keeps the amount, date and direction of imported lines as their source
// reported them, and every change lands in the audit log.
import { supabase } from "./supabase";

export type Category = {
  id: string;
  name: string;
  parent_id: string | null;
  kind: string;
  system_key: string | null;
  sort_order: number;
};
export type Vendor = { id: string; name: string };
export type PaymentMethod = { id: string; name: string; kind: string; masked_ref: string | null };
export type LedgerRefs = {
  categories: Category[]; vendors: Vendor[]; methods: PaymentMethod[];
  /** Event names used before, so the same event is spelled the same way. */
  events: string[];
};

/** The four kinds of cost a founder enters by hand, by the P&L line they land on. */
export const EXPENSE_TYPES = [
  {
    id: "travel", label: "Travel, food & other", roots: ["travel", "food", "misc"],
    hint: "Lands in CM1 as travelling, food and other cost.",
  },
  {
    id: "marketing", label: "Marketing (other)", roots: ["marketing_other"],
    hint: "Influencers, events, PR, sampling. Meta and Google ads come from their own connectors.",
  },
  {
    id: "commission", label: "Commission", roots: ["commissions"],
    hint: "Agent, marketplace or partner commission. Pick or add the kind of commission.",
  },
  {
    id: "variable", label: "Other variable cost", roots: ["other_variable"],
    hint: "Any cost that grows with orders and is not listed above. Pick or add a category.",
  },
] as const;
export type ExpenseType = (typeof EXPENSE_TYPES)[number]["id"];

/** Active categories, parents in sort order. Members who can only read get these too, for the filter. */
export async function loadCategories(workspaceId: string): Promise<Category[]> {
  const { data, error } = await supabase().from("categories").select("id, name, parent_id, kind, system_key, sort_order")
    .eq("workspace_id", workspaceId).eq("is_active", true).order("sort_order").order("name");
  if (error) throw new Error(error.message);
  return data as Category[];
}

/** Every account a line can name, retired ones too (old lines may still use them), for the Bank filter. */
export async function loadAllMethods(workspaceId: string): Promise<(PaymentMethod & { is_active: boolean })[]> {
  const { data, error } = await supabase().from("payment_methods").select("id, name, kind, masked_ref, is_active")
    .eq("workspace_id", workspaceId).order("name");
  if (error) throw new Error(error.message);
  return data as (PaymentMethod & { is_active: boolean })[];
}

export async function loadLedgerRefs(workspaceId: string): Promise<LedgerRefs> {
  const db = supabase();
  const [c, v, m, ev] = await Promise.all([
    db.from("categories").select("id, name, parent_id, kind, system_key, sort_order")
      .eq("workspace_id", workspaceId).eq("is_active", true).order("sort_order").order("name"),
    db.from("vendors").select("id, name").eq("workspace_id", workspaceId).order("name"),
    db.from("payment_methods").select("id, name, kind, masked_ref").eq("workspace_id", workspaceId).eq("is_active", true).order("name"),
    db.from("transactions").select("event_name").eq("workspace_id", workspaceId).not("event_name", "is", null)
      .order("occurred_on", { ascending: false }).limit(500),
  ]);
  const error = c.error ?? v.error ?? m.error ?? ev.error;
  if (error) throw new Error(error.message);
  const events = [...new Set((ev.data as { event_name: string }[]).map((x) => x.event_name))];
  return { categories: c.data as Category[], vendors: v.data as Vendor[], methods: m.data as PaymentMethod[], events };
}

/** Top-level category for each category, so sub-categories group under their parent. */
export function rootOf(categories: Category[]) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const memo = new Map<string, Category>();
  const find = (c: Category): Category => {
    if (memo.has(c.id)) return memo.get(c.id)!;
    const parent = c.parent_id ? byId.get(c.parent_id) : undefined;
    const root = parent && parent.id !== c.id ? find(parent) : c;
    memo.set(c.id, root);
    return root;
  };
  return (c: Category) => find(c);
}

/** Categories grouped under their top-level parent, parents in sort order. */
export function categoryGroups(categories: Category[], onlyRoots?: readonly string[]) {
  const root = rootOf(categories);
  const groups = new Map<string, { root: Category; items: Category[] }>();
  for (const c of categories) {
    const r = root(c);
    if (onlyRoots && !onlyRoots.includes(r.system_key ?? "")) continue;
    if (!groups.has(r.id)) groups.set(r.id, { root: r, items: [] });
    if (c.id !== r.id) groups.get(r.id)!.items.push(c);
  }
  return [...groups.values()].sort((a, b) => a.root.sort_order - b.root.sort_order);
}

/** "1,234.5" -> 123450 paise. Exact: no floating point. Null if not a positive amount. */
export function parseRupees(text: string): number | null {
  const s = text.replace(/[,\s₹]/g, "");
  const m = /^(\d{1,11})(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return null;
  const paise = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return paise > 0 ? paise : null;
}
export const rupeesText = (minor: number) => (minor % 100 === 0 ? String(minor / 100) : (minor / 100).toFixed(2));

/** "HDFC Current ··4821": the name, and the last four digits when they were given. */
export const methodLabel = (m: Pick<PaymentMethod, "name" | "masked_ref">) => {
  const last4 = m.masked_ref?.replace(/[^0-9]/g, "");
  return last4 ? `${m.name} ··${last4}` : m.name;
};

export type NewAccount = { name: string; last4: string; /** Its row number in the form, for messages. */ n?: number };

/** Adds bank accounts in one insert, so either all of them are saved or none. */
export async function addBankAccounts(workspaceId: string, accounts: NewAccount[]): Promise<PaymentMethod[]> {
  const db = supabase();
  const clean = accounts.map((a) => ({ ...a, name: a.name.trim().replace(/\s+/g, " ") }));
  // The database tells names apart by case, and the form only knows the accounts still in use,
  // so check every saved name, retired ones included, ignoring case.
  const { data: saved, error: readError } = await db.from("payment_methods").select("name, is_active").eq("workspace_id", workspaceId);
  if (readError) throw new Error(`Could not check the saved accounts: ${readError.message}`);
  for (const [i, a] of clean.entries()) {
    const clash = saved?.find((m) => m.name.toLowerCase() === a.name.toLowerCase());
    if (clash) {
      throw new Error(clash.is_active
        ? `"${clash.name}" is already saved. Choose it under Paid with, or give account ${a.n ?? i + 1} another name.`
        : `"${clash.name}" was saved before and is no longer in use. Give account ${a.n ?? i + 1} another name.`);
    }
  }
  const { data, error } = await db.from("payment_methods")
    .insert(clean.map((a) => ({
      workspace_id: workspaceId, kind: "bank", name: a.name,
      masked_ref: a.last4 ? `XXXX${a.last4}` : null,
    })))
    .select("id, name, kind, masked_ref");
  if (error) {
    // The name is unique in a workspace, including accounts that are no longer in use.
    if (error.code === "23505") throw new Error("An account with one of these names is already saved. Use a different name.");
    throw new Error(`Could not save the accounts: ${error.message}`);
  }
  return data as PaymentMethod[];
}

/** Today's date in India, as the ledger stores dates. */
export { todayIST } from "./format";

// crypto.randomUUID needs a secure context; the dev server is also opened over
// plain http on the local network, where only getRandomValues exists.
function randomKey() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function vendorId(workspaceId: string, refs: LedgerRefs, name: string): Promise<string | null> {
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) return null;
  const known = refs.vendors.find((v) => v.name.toLowerCase() === clean.toLowerCase());
  if (known) return known.id;
  const { data, error } = await supabase().from("vendors").insert({ workspace_id: workspaceId, name: clean }).select("id").single();
  if (error) throw new Error(`Could not add vendor: ${error.message}`);
  refs.vendors.push({ id: data.id, name: clean });
  return data.id as string;
}

/** Adds a sub-category under `parent`, or returns the one already there with that name. */
export async function addSubCategory(workspaceId: string, refs: LedgerRefs, parent: Category, name: string): Promise<Category> {
  const clean = name.trim().replace(/\s+/g, " ");
  const known = refs.categories.find((c) => c.parent_id === parent.id && c.name.toLowerCase() === clean.toLowerCase());
  if (known) return known;
  const { data, error } = await supabase().from("categories")
    .insert({ workspace_id: workspaceId, parent_id: parent.id, name: clean, kind: parent.kind, sort_order: parent.sort_order })
    .select("id, name, parent_id, kind, system_key, sort_order").single();
  if (error) throw new Error(`Could not add category: ${error.message}`);
  refs.categories.push(data as Category);
  return data as Category;
}

export type PaymentStatus = "paid" | "to_pay";

/** Channel, event and Paid / To pay of a line (see accounts.ts). */
export type LineTags = {
  channel: string;
  eventName: string;
  paymentStatus: PaymentStatus;
};

export type ExpenseInput = LineTags & {
  occurredOn: string;
  amountMinor: number;
  categoryId: string;
  vendor: string;
  paymentMethodId: string;
  description: string;
  notes: string;
  /** Capital put in is money in; every other entry is money out. */
  direction?: "in" | "out";
};

/**
 * paid_on is left empty here: a line paid when entered counts in cash on its own date, so editing
 * that date moves its cash too. Only marking a To pay bill paid records a separate paid date.
 */
const tagColumns = (t: LineTags) => ({
  channel: t.channel || "common",
  event_name: t.eventName.trim().replace(/\s+/g, " ") || null,
  payment_status: t.paymentStatus,
});

export async function addExpense(workspaceId: string, userId: string, refs: LedgerRefs, e: ExpenseInput) {
  const vendor_id = await vendorId(workspaceId, refs, e.vendor);
  const { error } = await supabase().from("transactions").insert({
    workspace_id: workspaceId,
    occurred_on: e.occurredOn,
    amount_minor: e.amountMinor,
    direction: e.direction ?? "out",
    category_id: e.categoryId,
    category_status: "confirmed",
    vendor_id,
    payment_method_id: e.paymentMethodId || null,
    description: e.description.trim() || null,
    notes: e.notes.trim() || null,
    created_via: "manual",
    dedupe_key: `manual-${randomKey()}`,
    // Entered by hand, so there is no bank line to match it to.
    reconciliation_status: "ignored",
    created_by: userId,
    ...tagColumns(e),
  });
  if (error) throw new Error(error.message);
}

export type StockInvoiceInput = {
  purchasedOn: string;
  invoiceNo: string;
  invoiceTotalMinor: number;
  gstMinor: number;
  gstClaimed: boolean;
  vendor: string;
  paymentMethodId: string;
  paymentStatus: PaymentStatus;
  notes: string;
};

export type StockSaved = { id: string; stock_minor: number; gst_minor: number; invoice_total_minor: number };

/**
 * Saves a supplier invoice for stock: a Stock purchase line, plus a GST paid line
 * when the GST credit is claimed (the database splits it: record_stock_purchase).
 */
export async function recordStockPurchase(workspaceId: string, refs: LedgerRefs, p: StockInvoiceInput): Promise<StockSaved> {
  const vendor_id = await vendorId(workspaceId, refs, p.vendor);
  const { data, error } = await supabase().rpc("record_stock_purchase", {
    p_workspace_id: workspaceId, p_purchased_on: p.purchasedOn, p_supplier: p.vendor.trim(), p_invoice_no: p.invoiceNo,
    p_invoice_total_minor: p.invoiceTotalMinor, p_gst_minor: p.gstMinor, p_gst_claimed: p.gstClaimed,
    p_vendor_id: vendor_id, p_payment_method_id: p.paymentMethodId || null, p_payment_status: p.paymentStatus,
    p_notes: p.notes, p_dedupe_key: `manual-${randomKey()}`,
  });
  if (error) throw new Error(error.message);
  return data as StockSaved;
}

/** Marks a To pay bill as paid on a date. */
export async function markPaid(workspaceId: string, id: string, paidOn: string, paymentMethodId: string | null) {
  const patch: Record<string, unknown> = { payment_status: "paid", paid_on: paidOn };
  if (paymentMethodId) patch.payment_method_id = paymentMethodId;
  const { data, error } = await supabase().from("transactions").update(patch).eq("id", id).eq("workspace_id", workspaceId).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("This bill could not be marked paid. It may have been deleted, or your role cannot edit the ledger.");
}

export type TransactionEdit = {
  occurredOn?: string;
  amountMinor?: number;
  categoryId: string | null;
  confirmCategory: boolean;
  vendor: string;
  /** Left out when the person did not change it, so a method no longer in use is never cleared by accident. */
  paymentMethodId?: string | null;
  description: string;
  notes: string;
  /** Left out for lines whose tags the form did not show. */
  tags?: LineTags;
  /** The date a bill was paid, when the form changes it. */
  paidOn?: string | null;
};

export async function updateTransaction(workspaceId: string, refs: LedgerRefs, id: string, e: TransactionEdit) {
  const patch: Record<string, unknown> = {
    vendor_id: await vendorId(workspaceId, refs, e.vendor),
    description: e.description.trim() || null,
    notes: e.notes.trim() || null,
  };
  if (e.paymentMethodId !== undefined) patch.payment_method_id = e.paymentMethodId;
  if (e.occurredOn) patch.occurred_on = e.occurredOn;
  if (e.amountMinor) patch.amount_minor = e.amountMinor;
  if (e.confirmCategory && e.categoryId) {
    patch.category_id = e.categoryId;
    patch.category_status = "confirmed";
    // the founder chose where it goes: the suggested new home is settled either way
    patch.suggested_category_id = null;
  }
  if (e.tags) {
    const t = tagColumns(e.tags);
    patch.channel = t.channel;
    patch.event_name = t.event_name;
    patch.payment_status = t.payment_status;
    // keep the paid date of a bill already paid; a bill paid now is paid on its date
    if (t.payment_status === "to_pay") patch.paid_on = null;
    else if (e.paidOn !== undefined) patch.paid_on = e.paidOn;
  }
  const { data, error } = await supabase().from("transactions").update(patch).eq("id", id).eq("workspace_id", workspaceId).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("This line could not be changed. It may have been deleted, or your role cannot edit the ledger.");
}

export async function deleteTransaction(workspaceId: string, id: string) {
  const { data, error } = await supabase().from("transactions").delete().eq("id", id).eq("workspace_id", workspaceId).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("This line could not be deleted. It may already be gone, or your role cannot edit the ledger.");
}
