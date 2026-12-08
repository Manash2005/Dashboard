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
export type PaymentMethod = { id: string; name: string; kind: string };
export type LedgerRefs = { categories: Category[]; vendors: Vendor[]; methods: PaymentMethod[] };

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

export async function loadLedgerRefs(workspaceId: string): Promise<LedgerRefs> {
  const db = supabase();
  const [c, v, m] = await Promise.all([
    db.from("categories").select("id, name, parent_id, kind, system_key, sort_order")
      .eq("workspace_id", workspaceId).eq("is_active", true).order("sort_order").order("name"),
    db.from("vendors").select("id, name").eq("workspace_id", workspaceId).order("name"),
    db.from("payment_methods").select("id, name, kind").eq("workspace_id", workspaceId).eq("is_active", true).order("name"),
  ]);
  const error = c.error ?? v.error ?? m.error;
  if (error) throw new Error(error.message);
  return { categories: c.data as Category[], vendors: v.data as Vendor[], methods: m.data as PaymentMethod[] };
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

/** Today's date in India, as the ledger stores dates. */
export const todayIST = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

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

export type ExpenseInput = {
  occurredOn: string;
  amountMinor: number;
  categoryId: string;
  vendor: string;
  paymentMethodId: string;
  description: string;
  notes: string;
};

export async function addExpense(workspaceId: string, userId: string, refs: LedgerRefs, e: ExpenseInput) {
  const vendor_id = await vendorId(workspaceId, refs, e.vendor);
  const { error } = await supabase().from("transactions").insert({
    workspace_id: workspaceId,
    occurred_on: e.occurredOn,
    amount_minor: e.amountMinor,
    direction: "out",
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
  });
  if (error) throw new Error(error.message);
}

export type TransactionEdit = {
  occurredOn?: string;
  amountMinor?: number;
  categoryId: string | null;
  confirmCategory: boolean;
  vendor: string;
  description: string;
  notes: string;
};

export async function updateTransaction(workspaceId: string, refs: LedgerRefs, id: string, e: TransactionEdit) {
  const patch: Record<string, unknown> = {
    vendor_id: await vendorId(workspaceId, refs, e.vendor),
    description: e.description.trim() || null,
    notes: e.notes.trim() || null,
  };
  if (e.occurredOn) patch.occurred_on = e.occurredOn;
  if (e.amountMinor) patch.amount_minor = e.amountMinor;
  if (e.confirmCategory && e.categoryId) {
    patch.category_id = e.categoryId;
    patch.category_status = "confirmed";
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
