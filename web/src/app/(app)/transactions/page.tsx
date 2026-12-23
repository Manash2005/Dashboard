"use client";

import { AnimatePresence, motion } from "motion/react";
import { Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Note, Page, PageHead, Segmented } from "@/components/kit";
import {
  AccountsDialog, DeleteDialog, EditDialog, ExpenseDialog, StructureOptions, type AddAccounts, type Saved,
} from "@/components/LedgerDialogs";
import { MonthSelect } from "@/components/MonthSelect";
import {
  ColumnFilter, RECON_FILTERS, TRANSACTION_COLUMNS, TransactionsTable, type ReconFilter, type TransactionRow,
} from "@/components/TransactionsTable";
import { NoAccess, useWorkspace } from "@/components/Workspace";
import { MONTHS_SHOWN, currentMonth, monthEnd, monthLabel, recentMonths } from "@/lib/format";
import { olderCategoryIds } from "@/lib/accounts";
import { loadAllMethods, loadCategories, loadLedgerRefs, methodLabel, type PaymentMethod } from "@/lib/ledger";
import { supabase } from "@/lib/supabase";
import { useLoad } from "@/lib/useLoad";

const VIEWS = [
  { id: "all", label: "All" },
  { id: "review", label: "Needs category" },
  { id: "unmatched", label: "Unmatched" },
  { id: "move", label: "To move" },
] as const;
type View = (typeof VIEWS)[number]["id"];
const PAGE = 25;
// Category filter values besides a category id: the two states that show a pill instead of a name.
const CAT_STATES = ["uncategorized", "suggested"];
// Bank filter value for lines with no account recorded.
const NO_BANK = "none";
const LAST_MONTH_KEY = "transactions.month";

function Transactions() {
  const { workspaceId, userId, permissions } = useWorkspace();
  const params = useSearchParams();
  const [view, setView] = useState<View>(() => VIEWS.find((v) => v.id === params.get("view"))?.id ?? "all");
  // Opens on the month the address names, else the one last viewed in this browser tab (so coming
  // back from Analytics keeps a back-dated expense in view), else this month, where today's land.
  const [month, setMonth] = useState(() => {
    const months = recentMonths(MONTHS_SHOWN);
    const remembered = typeof window === "undefined" ? null : sessionStorage.getItem(LAST_MONTH_KEY);
    return months.find((m) => m === params.get("month")) ?? months.find((m) => m === remembered) ?? currentMonth();
  });
  const [search, setSearch] = useState("");
  // Column filters, "all" when off. A category id, or one of CAT_STATES.
  const [cat, setCat] = useState(() => params.get("category") ?? "all");
  // An account id, NO_BANK, or "all".
  const [bank, setBank] = useState(() => params.get("bank") ?? "all");
  const [recon, setRecon] = useState<ReconFilter>(() =>
    RECON_FILTERS.find((r) => r.id === params.get("reconciliation"))?.id ?? "all");
  // Bank accounts added on this page, shown in Paid with without reloading the rest.
  const [addedMethods, setAddedMethods] = useState<PaymentMethod[]>([]);
  const [accountsFor, setAccountsFor] = useState<{ done: (added: PaymentMethod[]) => void } | null>(null);
  const [page, setPage] = useState(0);
  const [version, setVersion] = useState(0);
  // Accounting links here with ?add=stock to record a stock purchase.
  const [adding, setAdding] = useState<false | "any" | "stock">(() => (params.get("add") === "stock" ? "stock" : false));
  const [editing, setEditing] = useState<TransactionRow | null>(null);
  const [deleting, setDeleting] = useState<TransactionRow | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const allowed = permissions.has("finance.read");
  const canWrite = permissions.has("finance.write");

  useEffect(() => { sessionStorage.setItem(LAST_MONTH_KEY, month); }, [month]);

  // Keep the address in step with the filters, so a reload or a shared link opens the same view.
  useEffect(() => {
    const q = new URLSearchParams({ view, month });
    if (bank !== "all") q.set("bank", bank);
    if (cat !== "all") q.set("category", cat);
    if (recon !== "all") q.set("reconciliation", recon);
    const next = `/transactions?${q}`;
    if (location.pathname + location.search !== next) history.replaceState(history.state, "", next);
  }, [view, month, bank, cat, recon, params]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 4000);
    return () => clearTimeout(t);
  }, [flash]);

  // Every member who can read the ledger gets the categories, for the Category filter.
  const cats = useLoad(JSON.stringify(["cats", workspaceId, allowed, version]), async () =>
    allowed ? loadCategories(workspaceId) : []);
  const catList = cats?.data ?? null;
  // A category the address names that this workspace does not have (or no longer uses) is no filter.
  useEffect(() => {
    if (catList && cat !== "all" && !CAT_STATES.includes(cat) && !catList.some((c) => c.id === cat)) setCat("all");
  }, [catList, cat]);

  // Every account, retired ones too, for the Bank filter; reloaded after a save, which may have added one.
  const banks = useLoad(JSON.stringify(["banks", workspaceId, allowed, version]), async () =>
    allowed ? loadAllMethods(workspaceId) : []);
  const bankList = banks?.data ?? null;
  useEffect(() => {
    if (bankList && bank !== "all" && bank !== NO_BANK && !bankList.some((m) => m.id === bank)) setBank("all");
  }, [bankList, bank]);

  // "To move" lists every line still in an older category, whatever its month.
  const older = catList ? olderCategoryIds(catList) : null;
  const result = useLoad(JSON.stringify([workspaceId, view, month, search, bank, cat, recon, page, version, view === "move" ? older : null]), async () => {
    if (!allowed) throw new Error("no access");
    if (view === "move" && !older) return { rows: [] as TransactionRow[], total: 0 };
    let query = supabase()
      .from("transactions")
      .select(TRANSACTION_COLUMNS, { count: "exact" })
      .eq("workspace_id", workspaceId);
    if (view === "move") query = query.in("category_id", older!.length ? older! : ["00000000-0000-0000-0000-000000000000"]);
    else query = query.gte("occurred_on", month).lte("occurred_on", monthEnd(month));
    query = query
      .order("occurred_on", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id")
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (view === "review") query = query.in("category_status", ["uncategorized", "suggested"]);
    if (view === "unmatched") query = query.eq("reconciliation_status", "unmatched");
    if (bank === NO_BANK) query = query.is("payment_method_id", null);
    else if (bank !== "all") query = query.eq("payment_method_id", bank);
    if (CAT_STATES.includes(cat)) query = query.eq("category_status", cat);
    // A name shows in the Category column only once it is settled, so only those lines match it.
    else if (cat !== "all") query = query.eq("category_id", cat).in("category_status", ["rule", "confirmed"]);
    if (recon === "matched" || recon === "unmatched") query = query.eq("reconciliation_status", recon);
    if (recon === "ignored") query = query.eq("reconciliation_status", "ignored").neq("created_via", "manual");
    if (recon === "manual") query = query.eq("reconciliation_status", "ignored").eq("created_via", "manual");
    if (search.trim()) query = query.ilike("description", `%${search.trim().replace(/[%_\\]/g, "\\$&")}%`);
    const { data, count, error } = await query;
    if (error) throw new Error(error.message);
    return { rows: (data ?? []) as unknown as TransactionRow[], total: count ?? 0 };
  }, { keep: true });

  // A delete can leave the last page empty: step back to the new last page.
  const data = result?.data;
  useEffect(() => {
    if (data && data.total > 0 && data.rows.length === 0 && page > 0) setPage(Math.ceil(data.total / PAGE) - 1);
  }, [data, page]);

  // Categories, vendors and payment methods for the forms; loaded once, only for people who can write.
  const refs = useLoad(JSON.stringify(["refs", workspaceId, canWrite]), async () =>
    canWrite ? loadLedgerRefs(workspaceId) : null);

  if (!allowed) return <Page><PageHead title="Transactions" /><NoAccess what="the ledger" /></Page>;

  const changeFilter = (apply: () => void) => {
    apply();
    setPage(0);
  };
  const refresh = (message: string) => {
    setVersion((v) => v + 1);
    setFlash(message);
  };
  /** After a save, show the month the line is now in, so it never seems to vanish. */
  const showMonthOf = (day: string) => {
    const m = `${day.slice(0, 7)}-01`;
    if (m !== month && recentMonths(MONTHS_SHOWN).includes(m)) changeFilter(() => setMonth(m));
    return m;
  };
  const ready = refs?.data ?? null;
  const methods = ready
    ? [...ready.methods, ...addedMethods.filter((a) => !ready.methods.some((m) => m.id === a.id))]
      .sort((a, b) => a.name.localeCompare(b.name))
    : [];
  const addAccounts: AddAccounts = (done) => setAccountsFor({ done });

  const missesSearch = (description: string) =>
    !!search.trim() && !description.toLowerCase().includes(search.trim().toLowerCase());

  /** After adding, clear any filter that would hide the new line, as switching month does, so it never seems to vanish. */
  const showAdded = (saved: Saved) => {
    if (bank !== "all" && bank !== (saved.paymentMethodId ?? NO_BANK)) setBank("all");
    if (cat !== "all" && cat !== saved.categoryId) setCat("all");
    if (missesSearch(saved.description)) setSearch("");
    // A cost added by hand is categorised, with no bank line to match.
    if (view !== "all") setView("all");
    if (recon !== "all" && recon !== "manual") setRecon("all");
    setPage(0);
    return showMonthOf(saved.occurredOn);
  };

  /**
   * After an edit, stay on the same page, and if the Category filter no longer matches, follow the
   * line to its new category. The search is the person's own words, so it stays; the message says so.
   */
  const showEdited = (saved: Saved) => {
    // Saving with a category confirms it, so the line now shows that category's name.
    const now = saved.categoryId ?? "uncategorized";
    if (cat !== "all" && cat !== now) setCat(now);
    // Likewise follow the line to the account it now names.
    const account = saved.paymentMethodId ?? NO_BANK;
    if (bank !== "all" && bank !== account) setBank(account);
    return { month: showMonthOf(saved.occurredOn), hidden: missesSearch(saved.description) };
  };

  // Accounts added on this page show up before the list reloads.
  const bankOptions = [...(bankList ?? []), ...addedMethods.filter((a) => !bankList?.some((m) => m.id === a.id))]
    .sort((a, b) => a.name.localeCompare(b.name));
  const bankFilter = (showLabel = false) => (
    <ColumnFilter label="Bank" value={bank} onChange={(v) => changeFilter(() => setBank(v))} showLabel={showLabel}>
      <option value={NO_BANK}>Not recorded</option>
      {bankOptions.map((m) => (
        <option key={m.id} value={m.id}>{methodLabel(m)}{"is_active" in m && !m.is_active ? " (no longer in use)" : ""}</option>
      ))}
    </ColumnFilter>
  );
  const catFilter = (showLabel = false) => (
    <ColumnFilter label="Category" value={cat} onChange={(v) => changeFilter(() => setCat(v))} showLabel={showLabel}>
      <option value="uncategorized">Needs category</option>
      <option value="suggested">Suggestion to review</option>
      {catList && <StructureOptions categories={catList} />}
    </ColumnFilter>
  );
  const reconFilter = (showLabel = false) => (
    <ColumnFilter label="Reconciliation" value={recon} onChange={(v) => changeFilter(() => setRecon(v as ReconFilter))} showLabel={showLabel}>
      {RECON_FILTERS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
    </ColumnFilter>
  );

  return (
    <Page>
      <PageHead title="Transactions" sub="Every bank and payout line for the month, and costs added by hand.">
        <MonthSelect value={month} onChange={(m) => changeFilter(() => setMonth(m))} />
        {canWrite && (
          <button className="btn-primary" onClick={() => setAdding("any")} disabled={!ready}
            title={refs?.error ? `Could not load categories: ${refs.error}` : undefined}>
            <Plus className="h-4 w-4" aria-hidden="true" /> Add expense
          </button>
        )}
      </PageHead>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented<View> label="View" value={view} onChange={(v) => changeFilter(() => setView(v))}
          options={VIEWS.map((v) => ({ id: v.id, label: v.label }))} />
        <input className="field min-w-[12rem] flex-1 rounded-full bg-surface shadow-card sm:max-w-xs" type="search"
          placeholder="Search description" aria-label="Search description"
          value={search} onChange={(e) => changeFilter(() => setSearch(e.target.value))} />
        {/* The column headings are hidden on phones, so their filters sit here instead. */}
        <span className="flex flex-wrap gap-2 md:hidden">{bankFilter(true)}{catFilter(true)}{reconFilter(true)}</span>
      </div>
      {view === "move" && (
        <p className="mb-3 rounded-xl bg-info-tint px-4 py-2.5 text-sm text-info">
          Every line still in an older category, from all months. They count in the MIS as older categories to confirm.
          Edit each one to choose its new home; a suggested one is shown where there is one.
        </p>
      )}
      <div role="status" aria-live="polite" className="empty:hidden">
        <AnimatePresence>
          {flash && (
            <motion.p key={flash} initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              className="mb-3 rounded-xl bg-gain-tint px-4 py-2.5 text-sm text-gain">{flash}</motion.p>
          )}
        </AnimatePresence>
      </div>
      {!result && <Note>Loading transactions…</Note>}
      {result?.error && <Note tone="error">Could not load transactions: {result.error}</Note>}
      {result?.data && (
        <>
          <TransactionsTable rows={result.data.rows} dim={result.stale}
            filters={{ bank: bankFilter(), category: catFilter(), reconciliation: reconFilter() }}
            empty={
              <>
                No transactions match these filters.
                {(bank !== "all" || cat !== "all" || recon !== "all") && (
                  <button type="button" className="ml-2 cursor-pointer font-medium text-primary-text underline underline-offset-2"
                    onClick={() => changeFilter(() => { setBank("all"); setCat("all"); setRecon("all"); })}>Clear column filters</button>
                )}
              </>
            }
            onEdit={canWrite && ready ? setEditing : undefined} onDelete={canWrite && ready ? setDeleting : undefined} />
          {result.data.total > 0 && (
            <div className="mt-3 flex items-center justify-between px-1 text-sm text-fg2">
              <span>{page * PAGE + 1}–{page * PAGE + result.data.rows.length} of {result.data.total}</span>
              <span className="flex gap-2">
                <button className="btn-quiet btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
                <button className="btn-quiet btn-sm" disabled={(page + 1) * PAGE >= result.data.total} onClick={() => setPage(page + 1)}>Next</button>
              </span>
            </div>
          )}
        </>
      )}

      {ready && (
        <>
          <ExpenseDialog open={!!adding} initialGroup={adding === "stock" ? "g_stock" : undefined} onClose={() => setAdding(false)} workspaceId={workspaceId} userId={userId} refs={ready}
            methods={methods} onAddAccounts={addAccounts}
            onSaved={(saved) => {
              setAdding(false);
              refresh(`Expense added to ${monthLabel(showAdded(saved))}.`);
            }} />
          <EditDialog row={editing} onClose={() => setEditing(null)} workspaceId={workspaceId} refs={ready}
            methods={methods} onAddAccounts={addAccounts}
            onSaved={(saved) => {
              const moved = editing && saved.occurredOn.slice(0, 7) !== editing.occurred_on.slice(0, 7);
              setEditing(null);
              const { month: m, hidden } = showEdited(saved);
              refresh(`${moved ? `Changes saved. It is now in ${monthLabel(m)}.` : "Changes saved."}${hidden ? " It no longer matches your search." : ""}`);
            }}
            onDelete={(row) => { setEditing(null); setDeleting(row); }} />
          <AccountsDialog open={!!accountsFor} onClose={() => setAccountsFor(null)} workspaceId={workspaceId} methods={methods}
            onAdded={(added) => {
              setAddedMethods((ms) => [...ms, ...added]);
              accountsFor?.done(added);
              setAccountsFor(null);
            }} />
          <DeleteDialog row={deleting} onClose={() => setDeleting(null)} workspaceId={workspaceId}
            onDeleted={() => { setDeleting(null); refresh("Transaction deleted."); }} />
        </>
      )}
    </Page>
  );
}

export default function Page_() {
  return (
    <Suspense>
      <Transactions />
    </Suspense>
  );
}
