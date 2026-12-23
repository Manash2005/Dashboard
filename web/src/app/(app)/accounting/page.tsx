"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { AccountingView } from "@/components/AccountingView";
import { Note, Page, PageHead } from "@/components/kit";
import { MonthSelect } from "@/components/MonthSelect";
import { Field, Sheet } from "@/components/Sheet";
import { NoAccess, useWorkspace } from "@/components/Workspace";
import { loadAccounting, type ToPay } from "@/lib/accounting";
import { MONTHS_SHOWN, currentMonth, dayLabel, earliestEntryDate, moneyExact, monthEnd, recentMonths, todayIST } from "@/lib/format";
import { loadAllMethods, markPaid, methodLabel } from "@/lib/ledger";
import { useLoad } from "@/lib/useLoad";

function PayDialog({ row, onClose, onPaid, workspaceId }: { row: ToPay | null; onClose: () => void; onPaid: () => void; workspaceId: string }) {
  const [date, setDate] = useState(todayIST());
  const [methodId, setMethodId] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const methods = useLoad(JSON.stringify(["methods", workspaceId, !!row]), async () => (row ? loadAllMethods(workspaceId) : []));
  useEffect(() => { setDate(todayIST()); setMethodId(""); setProblem(null); setBusy(false); }, [row]);
  const save = async () => {
    if (!row || busy) return;
    if (!date || date > todayIST() || date < earliestEntryDate()) return setProblem("Pick the date it was paid (today or earlier).");
    if (date < row.occurred_on) return setProblem(`It cannot be paid before its bill date, ${dayLabel(row.occurred_on)}.`);
    setBusy(true);
    try { await markPaid(workspaceId, row.id, date, methodId || null); onPaid(); }
    catch (e) { setProblem((e as Error).message); setBusy(false); }
  };
  return (
    <Sheet open={!!row} onClose={onClose} title="Mark as paid" sub={row ? `${row.description ?? "Bill"} · ${moneyExact(row.amount_minor)}` : undefined}>
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Paid on"><input className="field" type="date" value={date} min={row?.occurred_on} max={todayIST()} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Paid with (optional)">
            <select className="field cursor-pointer" value={methodId} onChange={(e) => setMethodId(e.target.value)}>
              <option value="">Keep as it is</option>
              {(methods?.data ?? []).filter((m) => m.is_active).map((m) => <option key={m.id} value={m.id}>{methodLabel(m)}</option>)}
            </select>
          </Field>
        </div>
        {problem && <p role="alert" className="rounded-xl bg-loss-tint px-3.5 py-2.5 text-sm text-loss">{problem}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-quiet" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Mark paid"}</button>
        </div>
      </div>
    </Sheet>
  );
}

function Accounting() {
  const { workspaceId, permissions } = useWorkspace();
  const params = useSearchParams();
  const [month, setMonth] = useState(() => recentMonths(MONTHS_SHOWN).find((m) => m === params.get("month")) ?? currentMonth());
  const [version, setVersion] = useState(0);
  const [paying, setPaying] = useState<ToPay | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const allowed = permissions.has("finance.read");
  const canWrite = permissions.has("finance.write");

  useEffect(() => {
    const next = `/accounting?month=${month}`;
    if (location.pathname + location.search !== next) history.replaceState(history.state, "", next);
  }, [month]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 4000);
    return () => clearTimeout(t);
  }, [flash]);

  const result = useLoad(JSON.stringify([workspaceId, month, version]), () =>
    allowed ? loadAccounting(workspaceId, { from: month, to: monthEnd(month) }) : Promise.reject(new Error("no access")), { keep: true });

  return (
    <Page>
      <PageHead title="Accounting" sub="The company's own expenses, other money out, what was spent on stock, cash by month and bills to pay.">
        <MonthSelect value={month} onChange={setMonth} />
      </PageHead>
      {!allowed ? <NoAccess what="the ledger" /> : (
        <>
          {flash && <p role="status" className="mb-3 rounded-xl bg-gain-tint px-4 py-2.5 text-sm text-gain">{flash}</p>}
          {!result && <Note>Adding up the figures…</Note>}
          {result?.error && <Note tone="error">Could not load the figures: {result.error}</Note>}
          {result?.data && (
            <div className={`transition-opacity duration-300 ${result.stale ? "opacity-60" : ""}`} aria-busy={result.stale}>
              <AccountingView data={result.data} onPay={setPaying} canWrite={canWrite} />
            </div>
          )}
          <PayDialog row={paying} workspaceId={workspaceId} onClose={() => setPaying(null)}
            onPaid={() => { setPaying(null); setVersion((v) => v + 1); setFlash("Marked as paid."); }} />
        </>
      )}
    </Page>
  );
}

export default function AccountingPage() {
  return (
    <Suspense>
      <Accounting />
    </Suspense>
  );
}
