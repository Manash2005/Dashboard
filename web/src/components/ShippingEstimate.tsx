"use client";

import { useState } from "react";
import type { Courier } from "@/lib/couriers";
import { supabase } from "@/lib/supabase";

/** Where parcels leave from, so the courier's rate calculator can price each one. */
export function ShippingEstimate({ courier, sourceId, pincode, weight, onSaved }: {
  courier: Courier;
  sourceId: string;
  pincode?: string;
  weight?: number;
  onSaved: (flash: string) => void;
}) {
  const [editing, setEditing] = useState(!pincode);
  const [from, setFrom] = useState(pincode ?? "");
  const [kg, setKg] = useState(String(weight ?? 0.5));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^[1-9]\d{5}$/.test(from.trim())) return setError("Enter the 6-digit pincode your parcels are picked up from.");
    if (!(Number(kg) > 0 && Number(kg) <= 50)) return setError("Enter a parcel weight between 0 and 50 kg.");
    setBusy(true);
    const { error } = await supabase().rpc("courier_set_estimates", { p_source_id: sourceId, p_pickup_pincode: from.trim(), p_weight_kg: Number(kg) });
    setBusy(false);
    if (error) return setError(`Could not save: ${error.message}`);
    setEditing(false);
    onSaved(`Saved. ${courier.name} shipping is estimated at the next sync, within 5 minutes.`);
  }

  return (
    <div className="mt-4 border-t border-line pt-4">
      <p className="text-sm font-medium">Shipping cost (estimated)</p>
      <p className="mt-1 text-xs text-fg2">
        {courier.name} does not share what it charged, so the MIS uses its rate calculator: the price before GST, without COD or RTO fees.
      </p>
      {editing ? (
        <form className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={save}>
          <label className="grid gap-1 text-xs text-fg2">
            Pickup pincode
            <input className="field w-full min-w-0" inputMode="numeric" maxLength={6} value={from} onChange={(e) => setFrom(e.target.value)} disabled={busy} />
          </label>
          <label className="grid gap-1 text-xs text-fg2">
            Usual parcel weight (kg)
            <input className="field w-full min-w-0" inputMode="decimal" value={kg} onChange={(e) => setKg(e.target.value)} disabled={busy} />
          </label>
          <button className="btn-primary btn-sm" disabled={busy}>Save</button>
        </form>
      ) : (
        <p className="mt-2 flex flex-wrap items-center gap-3 text-sm">
          From {pincode}, {weight} kg a parcel
          <button className="btn-quiet btn-sm" onClick={() => setEditing(true)}>Change</button>
        </p>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-loss">{error}</p>}
    </div>
  );
}
