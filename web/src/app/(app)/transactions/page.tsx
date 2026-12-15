"use client";

import { AnimatePresence, motion } from "motion/react";
import { Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Note, Page, PageHead, Segmented } from "@/components/kit";
import { DeleteDialog, EditDialog, ExpenseDialog } from "@/components/LedgerDialogs";
import { MonthSelect } from "@/components/MonthSelect";
import { TRANSACTION_COLUMNS, TransactionsTable, type TransactionRow } from "@/components/TransactionsTable";
import { NoAccess, useWorkspace } from "@/components/Workspace";
import { MONTHS_SHOWN, currentMonth, monthEnd, monthLabel, recentMonths } from "@/lib/format";
import { loadLedgerRefs } from "@/lib/ledger";
import { supabase } from "@/lib/supabase";
import { useLoad } from "@/lib/useLoad";

const VIEWS = [
  { id: "all", label: "All" },
  { id: "review", label: "Needs category" },
  { id: "unmatched", label: "Unmatched" },
] as const;
type View = (typeof VIEWS)[number]["id"];
const PAGE = 25;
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
  const [page, setPage] = useState(0);
  const [version, setVersion] = useState(0);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TransactionRow | null>(null);
  const [deleting, setDeleting] = useState<TransactionRow | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const allowed = permissions.has("finance.read");
  const canWrite = permissions.has("finance.write");

  useEffect(() => { sessionStorage.setItem(LAST_MONTH_KEY, month); }, [month]);

  // Keep the address in step with the filters, so a reload or a shared link opens the same view.
  useEffect(() => {
    const next = `/transactions?view=${view}&month=${month}`;
    if (location.pathname + location.search !== next) history.replaceState(history.state, "", next);
  }, [view, month, params]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 4000);
    return () => clearTimeout(t);
  }, [flash]);

  const result = useLoad(JSON.stringify([workspaceId, view, month, search, page, version]), async () => {
    if (!allowed) throw new Error("no access");
    let query = supabase()
      .from("transactions")
      .select(TRANSACTION_COLUMNS, { count: "exact" })
      .eq("workspace_id", workspaceId)
      .gte("occurred_on", month)
      .lte("occurred_on", monthEnd(month))
      .order("occurred_on", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id")
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (view === "review") query = query.in("category_status", ["uncategorized", "suggested"]);
    if (view === "unmatched") query = query.eq("reconciliation_status", "unmatched");
    if (search.trim()) query = query.ilike("description", `%${search.trim().replace(/[%_\\]/g, "\\$&")}%`);
    const { data, count, error } = await query;
    if (error) throw new Error(error.message);
    return { rows: (data ?? []) as unknown as TransactionRow[], total: count ?? 0 };
  }, { keep: true });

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

  return (
    <Page>
      <PageHead title="Transactions" sub="Every bank and payout line for the month, and costs added by hand.">
        <MonthSelect value={month} onChange={(m) => changeFilter(() => setMonth(m))} />
        {canWrite && (
          <button className="btn-primary" onClick={() => setAdding(true)} disabled={!ready}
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
      </div>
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
      {result?.data && (result.data.rows.length === 0 ? (
        <Note>No transactions match these filters.</Note>
      ) : (
        <>
          <TransactionsTable rows={result.data.rows} dim={result.stale}
            onEdit={canWrite && ready ? setEditing : undefined} onDelete={canWrite && ready ? setDeleting : undefined} />
          <div className="mt-3 flex items-center justify-between px-1 text-sm text-fg2">
            <span>{page * PAGE + 1}–{page * PAGE + result.data.rows.length} of {result.data.total}</span>
            <span className="flex gap-2">
              <button className="btn-quiet btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
              <button className="btn-quiet btn-sm" disabled={(page + 1) * PAGE >= result.data.total} onClick={() => setPage(page + 1)}>Next</button>
            </span>
          </div>
        </>
      ))}

      {ready && (
        <>
          <ExpenseDialog open={adding} onClose={() => setAdding(false)} workspaceId={workspaceId} userId={userId} refs={ready}
            onSaved={(day) => {
              setAdding(false);
              refresh(`Expense added to ${monthLabel(showMonthOf(day))}.`);
            }} />
          <EditDialog row={editing} onClose={() => setEditing(null)} workspaceId={workspaceId} refs={ready}
            onSaved={(day) => {
              const moved = editing && day.slice(0, 7) !== editing.occurred_on.slice(0, 7);
              setEditing(null);
              const m = showMonthOf(day);
              refresh(moved ? `Changes saved. It is now in ${monthLabel(m)}.` : "Changes saved.");
            }}
            onDelete={(row) => { setEditing(null); setDeleting(row); }} />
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
