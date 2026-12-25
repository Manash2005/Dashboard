"use client";

import { FileUp, Loader2 } from "lucide-react";
import { useRef, useState } from "react";
import type { Courier } from "@/lib/couriers";
import { moneyExact } from "@/lib/format";
import { MAX_BYTES, paidRows, readReport, type Preview, type RemittanceRow, type Report } from "@/lib/remittance";
import { supabase } from "@/lib/supabase";

type Picked = { name: string; report: Report };
type Checked = { rows: RemittanceRow[]; unpaid: number; unreadable: number; preview: Preview };

const parcels = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "parcel" : "parcels"}`;
const todayInIndia = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

/** Upload a courier's COD remittance report: pick the file, see what it changes, save. */
export function RemittanceUpload({ courier, workspaceId, onSaved }: {
  courier: Courier;
  workspaceId: string;
  onSaved: (flash: string) => void;
}) {
  const [picked, setPicked] = useState<Picked | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  function reset() {
    setPicked(null);
    setChecked(null);
    setError(null);
  }

  async function send(name: string, rows: RemittanceRow[], apply: boolean): Promise<Preview> {
    const { data, error } = await supabase().rpc("courier_remittance_import", {
      p_workspace_id: workspaceId, p_courier: courier.kind, p_rows: rows, p_file_name: name, p_apply: apply,
    });
    if (error) throw new Error(`Could not read the report: ${error.message}`);
    return data as Preview;
  }

  async function check(p: Picked) {
    setChecked(null);
    setError(null);
    if (p.report.columns.awb < 0 || p.report.columns.date < 0) return; // the founder picks the columns
    setBusy(true);
    try {
      const read = paidRows(p.report, todayInIndia());
      if (read.rows.length === 0) throw new Error("No paid parcels found. Check that the right columns are chosen.");
      setChecked({ ...read, preview: await send(p.name, read.rows, false) });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read the report.");
    } finally {
      setBusy(false);
    }
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    reset();
    try {
      if (file.size > MAX_BYTES) throw new Error("This file is over 10 MB. Download a shorter period.");
      const bytes = await file.arrayBuffer();
      const head = new Uint8Array(bytes.slice(0, 2));
      if ((head[0] === 0x50 && head[1] === 0x4b) || (head[0] === 0xd0 && head[1] === 0xcf)) {
        throw new Error("This is an Excel file. Download the report as CSV, or in Excel choose File, Save As, CSV.");
      }
      const next = { name: file.name, report: readReport(new TextDecoder().decode(bytes)) };
      setPicked(next);
      await check(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read the file.");
    }
  }

  function choose(key: "awb" | "date", at: number) {
    if (!picked) return;
    const next = { ...picked, report: { ...picked.report, columns: { ...picked.report.columns, [key]: at } } };
    setPicked(next);
    void check(next);
  }

  async function save() {
    if (!picked || !checked) return;
    setBusy(true);
    setError(null);
    try {
      const done = await send(picked.name, checked.rows, true);
      reset();
      onSaved(`${parcels(done.newly_paid)} confirmed as paid. ${courier.name} COD awaiting is now ${moneyExact(done.awaiting_after_minor)}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the report.");
    } finally {
      setBusy(false);
    }
  }

  const p = checked?.preview;
  const notes = checked && p ? [
    p.unknown > 0 && `Not in Founder OS, skipped: ${parcels(p.unknown)}.`,
    checked.unpaid > 0 && `Not paid yet, still awaiting: ${parcels(checked.unpaid)}.`,
    checked.unreadable > 0 && `Payment date could not be read, skipped: ${parcels(checked.unreadable)}.`,
    p.amount_differs > 0 && `Amount differs from the courier's COD amount, which is kept: ${parcels(p.amount_differs)}.`,
  ].filter((x): x is string => Boolean(x)) : [];

  return (
    <div className="mt-4 border-t border-line pt-4">
      <p className="text-sm font-medium">COD remittance</p>
      <p className="mt-1 text-xs text-fg2">
        {courier.name} does not tell Founder OS when it pays you, so COD counts as received 2 business days after delivery and the
        Dashboard asks whether it came. Its remittance report (CSV) confirms many at once; only the tracking number, date and amount are read.
      </p>
      <input ref={input} type="file" accept=".csv,text/csv" className="sr-only" tabIndex={-1} aria-label={`${courier.name} remittance report`}
        onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
      {!picked && (
        <button className="btn-quiet btn-sm mt-3" onClick={() => input.current?.click()} disabled={busy}>
          <FileUp className="h-3.5 w-3.5" aria-hidden="true" /> Upload remittance report
        </button>
      )}

      {picked && (
        <div className="mt-3 grid gap-3">
          <p className="truncate text-sm">{picked.name}</p>
          {!p && !busy && (
            <div className="grid gap-3 sm:grid-cols-2">
              {(["awb", "date"] as const).map((key) => (
                <label key={key} className="grid gap-1 text-xs text-fg2">
                  {key === "awb" ? "Column with the tracking number (AWB)" : "Column with the date you were paid"}
                  <select className="field" value={picked.report.columns[key]} onChange={(e) => choose(key, Number(e.target.value))}>
                    <option value={-1}>Choose a column</option>
                    {picked.report.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                  </select>
                </label>
              ))}
            </div>
          )}
          {p && (
            <div className="text-sm" role="status">
              <p>
                {p.newly_paid > 0
                  ? <>{parcels(p.newly_paid)} will be confirmed as paid ({moneyExact(p.newly_paid_minor)}). {courier.name} COD awaiting goes from {moneyExact(p.awaiting_before_minor)} to <strong>{moneyExact(p.awaiting_after_minor)}</strong>.</>
                  : p.matched > 0 ? "Every parcel in this report is already confirmed as paid." : "None of the parcels in this report are in Founder OS."}
              </p>
              {notes.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-fg2">{notes.map((t) => <li key={t}>{t}</li>)}</ul>}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {p && p.newly_paid > 0 && <button className="btn-primary btn-sm" onClick={save} disabled={busy}>Save</button>}
            <button className="btn-quiet btn-sm" onClick={reset} disabled={busy}>{p && p.newly_paid === 0 ? "Close" : "Cancel"}</button>
            {busy && <Loader2 className="h-5 w-5 animate-spin self-center text-fg3" aria-label="Checking the report" />}
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-loss">{error}</p>}
    </div>
  );
}
