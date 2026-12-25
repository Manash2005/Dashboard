"use client";

import { useCallback, useEffect, useState } from "react";
import type { Courier } from "@/lib/couriers";
import { MONTHS_SHOWN, addMonths, currentMonth, moneyExact, monthLabel, recentMonths } from "@/lib/format";
import { supabase } from "@/lib/supabase";

type Spend = { month: string; entered_minor: number; includes_gst: boolean };

/** What the courier really charged in a month, typed from its panel: replaces that month's estimates in the MIS. */
export function CourierSpend({ courier, workspaceId, sourceId, onSaved }: {
  courier: Courier;
  workspaceId: string;
  sourceId: string;
  onSaved: (flash: string) => void;
}) {
  const months = recentMonths(MONTHS_SHOWN).slice(1); // finished months only
  const [rows, setRows] = useState<Spend[]>([]);
  const [month, setMonth] = useState(addMonths(currentMonth(), -1));
  const [amount, setAmount] = useState("");
  const [gst, setGst] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase().from("courier_month_spend").select("month, entered_minor, includes_gst")
      .eq("workspace_id", workspaceId).eq("courier", courier.kind).order("month", { ascending: false });
    if (error) setError("Could not load the months already saved.");
    else setRows(data as Spend[]);
  }, [workspaceId, courier.kind]);
  useEffect(() => { void load(); }, [load]);

  async function save(target: string, minor: number | null, flash: string) {
    setError(null);
    setBusy(true);
    const { error } = await supabase().rpc("courier_set_month_spend", {
      p_source_id: sourceId, p_month: target, p_amount_minor: minor, p_includes_gst: minor === null ? null : gst,
    });
    setBusy(false);
    if (error) return setError(`Could not save: ${error.message}`);
    setAmount("");
    await load();
    onSaved(flash);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const rupees = amount.replace(/[₹,\s]/g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(rupees)) return setError("Enter the amount in rupees, for example 499.");
    void save(month, Math.round(Number(rupees) * 100), `Saved. ${monthLabel(month)} now uses your real ${courier.name} spend.`);
  }

  return (
    <div className="mt-4 border-t border-line pt-4">
      <p className="text-sm font-medium">Real monthly spend</p>
      <p className="mt-1 text-xs text-fg2">
        Know what {courier.name} charged in a month? It replaces that month&apos;s estimates in the MIS. Enter charges, not wallet recharges, and do not add them in Transactions too.
      </p>
      <form className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={submit}>
        <label className="grid gap-1 text-xs text-fg2">
          Month
          <select className="field w-full min-w-0" value={month} onChange={(e) => setMonth(e.target.value)} disabled={busy}>
            {months.map((m) => <option key={m} value={m}>{monthLabel(m, "short")}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs text-fg2">
          Amount spent (₹)
          <input className="field w-full min-w-0" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={busy} />
        </label>
        <button className="btn-primary btn-sm" disabled={busy}>Save month</button>
        <label className="flex items-center gap-2 text-xs text-fg2 sm:col-span-3">
          <input type="checkbox" checked={gst} onChange={(e) => setGst(e.target.checked)} disabled={busy} />
          This amount includes 18% GST (the MIS counts it without GST)
        </label>
      </form>
      {error && <p role="alert" className="mt-3 text-sm text-loss">{error}</p>}
      {rows.length > 0 && (
        <ul className="mt-3 divide-y divide-line text-sm" aria-label={`${courier.name} spend by month`}>
          {rows.map((r) => (
            <li key={r.month} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{monthLabel(r.month)}: <span className="font-medium">{moneyExact(r.entered_minor)}</span>{" "}
                <span className="text-fg2">{r.includes_gst ? "with GST" : "before GST"}</span></span>
              <button className="btn-quiet btn-sm" disabled={busy} aria-label={`Remove ${monthLabel(r.month)}`}
                onClick={() => void save(r.month, null, `Removed. ${monthLabel(r.month)} uses estimates again.`)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
