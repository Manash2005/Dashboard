"use client";

import { useEffect, useState } from "react";
import { Card, CardTitle } from "@/components/kit";
import { dayLabel, moneyExact } from "@/lib/format";
import { supabase } from "@/lib/supabase";

type Check = { courier: string; due_on: string; parcels: number; amount_minor: number; asked_before: boolean; shipment_ids: string[] };

const NAME: Record<string, string> = { shadowfax: "Shadowfax" };
const SHOWN = 4;

/**
 * COD payouts counted as received because their day came, not because the courier said so.
 * "Yes" confirms one; "Not yet" puts it back in COD awaiting and asks again after 2 days.
 */
export function PayoutCheck({ workspaceId, onChanged }: { workspaceId: string; onChanged: () => void }) {
  const [checks, setChecks] = useState<Check[]>([]);
  const [version, setVersion] = useState(0);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    supabase().rpc("cod_payout_checks", { p_workspace_id: workspaceId }).then(({ data, error }) => {
      if (!live) return;
      if (error) setError(`Could not load the payouts to confirm: ${error.message}`);
      else setChecks((data ?? []) as Check[]);
    });
    return () => { live = false; };
  }, [workspaceId, version]);

  async function answer(ids: string[], received: boolean) {
    setBusy(true);
    setError(null);
    const { error } = await supabase().rpc("cod_payout_answer", { p_workspace_id: workspaceId, p_shipment_ids: ids, p_received: received });
    setBusy(false);
    if (error) return setError(`Could not save your answer: ${error.message}`);
    setSaid(received ? "Saved as received." : "Back in COD awaiting. It counts as received again in 2 days, and you will be asked then.");
    setVersion((v) => v + 1);
    onChanged();
  }

  if (checks.length === 0) {
    return said || error ? <p role="status" className={`mb-4 text-sm ${error ? "text-loss" : "text-gain"}`}>{error ?? said}</p> : null;
  }
  const shown = all ? checks : checks.slice(0, SHOWN);
  return (
    <Card label="COD payouts to confirm" className="mb-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle>Did these COD payouts come?</CardTitle>
          <p className="mt-1 text-sm text-fg2">
            Estimated: counted as received 2 business days after delivery. Check your bank and tell us if one has not come.
          </p>
        </div>
        {checks.length > 1 && (
          <button className="btn-quiet btn-sm" disabled={busy} onClick={() => answer(checks.flatMap((c) => c.shipment_ids), true)}>All received</button>
        )}
      </div>
      <ul className="mt-3 divide-y divide-line">
        {shown.map((c) => {
          const what = `${NAME[c.courier] ?? c.courier} payout of ${moneyExact(c.amount_minor)}`;
          return (
            <li key={`${c.courier}-${c.due_on}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
              <div className="min-w-0 text-sm">
                <span className="font-semibold tabular-nums">{moneyExact(c.amount_minor)}</span>
                <span className="text-fg2"> · {NAME[c.courier] ?? c.courier} · {c.parcels} {c.parcels === 1 ? "parcel" : "parcels"} · expected by {dayLabel(c.due_on)}</span>
                {c.asked_before && <span className="text-attention"> · asked before</span>}
              </div>
              <div className="flex gap-2">
                <button className="btn-primary btn-sm" disabled={busy} aria-label={`Yes, ${what} came`} onClick={() => answer(c.shipment_ids, true)}>Yes, it came</button>
                <button className="btn-quiet btn-sm" disabled={busy} aria-label={`${what} has not come yet`} onClick={() => answer(c.shipment_ids, false)}>Not yet</button>
              </div>
            </li>
          );
        })}
      </ul>
      {checks.length > SHOWN && (
        <button className="btn-quiet btn-sm mt-2 self-start" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${checks.length}`}</button>
      )}
      {said && <p role="status" className="mt-2 text-sm text-gain">{said}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-loss">{error}</p>}
    </Card>
  );
}
