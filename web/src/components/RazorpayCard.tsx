"use client";

import { CreditCard, Loader2, Plug } from "lucide-react";
import { useState } from "react";
import { Card, CardTitle } from "@/components/kit";
import { supabase } from "@/lib/supabase";

export type RazorpaySource = {
  id: string;
  status: string;
  config: { key_id?: string; mode?: string; connected_via?: string; reauth_required?: boolean } | null;
};

async function bearer() {
  const { data } = await supabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Your session ended. Sign in again.");
  return `Bearer ${token}`;
}

/**
 * Connect Razorpay with an API key (Key ID + Key Secret). Settlements sync every 6 hours and add
 * Razorpay's fees (GST included) to the P&L's payment gateway line.
 */
export function RazorpayCard({ workspaceId, source, canManage, loading, syncLine, onChanged }: {
  workspaceId: string;
  source: RazorpaySource | null;
  canManage: boolean;
  loading: boolean;
  syncLine: React.ReactNode;
  onChanged: (flash: string) => void;
}) {
  const [keyId, setKeyId] = useState("");
  const [keySecret, setKeySecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [replacing, setReplacing] = useState(false);

  const live = !!source && source.status !== "disconnected" && !!source.config?.key_id && !source.config?.reauth_required;

  async function connect() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/connect/razorpay", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: await bearer() },
        body: JSON.stringify({ workspaceId, keyId, keySecret }),
      });
      const body = (await res.json().catch(() => ({}))) as { mode?: string; error?: string };
      if (!res.ok) throw new Error(body.error ?? "Could not connect Razorpay.");
      setKeyId("");
      setKeySecret("");
      setReplacing(false);
      onChanged(body.mode === "test"
        ? "Razorpay connected with a test key. Test-mode settlements sync within 5 minutes; switch to a live key for real numbers."
        : "Razorpay connected. Settlements sync within 5 minutes, then every 6 hours.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not connect Razorpay.");
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!source) return;
    setBusy(true);
    const { error } = await supabase().rpc("source_disconnect", { p_source_id: source.id });
    setBusy(false);
    setConfirming(false);
    if (error) setError(error.message);
    else onChanged("Razorpay disconnected. The fees already brought in stay.");
  }

  return (
    <Card label="Razorpay">
      <div className="flex items-start gap-4">
        <span className="grid h-12 w-12 flex-none place-items-center rounded-2xl bg-primary-tint text-primary-text">
          <CreditCard className="h-6 w-6" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <CardTitle>Razorpay</CardTitle>
          <p className="mt-1 text-sm text-fg2">
            Settlements and Razorpay&apos;s fees (GST included), for the payment gateway line of your P&amp;L.
            Read-only: Founder OS only reads settlements.
          </p>
        </div>
      </div>

      {loading ? (
        <p className="mt-5 text-sm text-fg2">Loading…</p>
      ) : live && !replacing ? (
        <div className="mt-5 rounded-2xl bg-sunken p-4">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            <span className="h-2 w-2 rounded-full bg-gain" aria-hidden="true" />
            <span className="break-all">{source!.config?.key_id}</span>
            {source!.config?.mode === "test" && (
              <span className="rounded-full bg-attention-tint px-2 py-0.5 text-xs font-medium text-attention">Test mode</span>
            )}
          </p>
          <div className="mt-2">{syncLine}</div>
          {canManage && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {!confirming ? (
                <>
                  <button className="btn-quiet btn-sm" onClick={() => setReplacing(true)} disabled={busy}>Change key</button>
                  <button className="btn-quiet btn-sm" onClick={() => setConfirming(true)} disabled={busy}>Disconnect</button>
                </>
              ) : (
                <>
                  <span className="text-sm text-fg2">Stop syncing Razorpay?</span>
                  <button className="btn-danger btn-sm" onClick={disconnect} disabled={busy}>Disconnect</button>
                  <button className="btn-quiet btn-sm" onClick={() => setConfirming(false)} disabled={busy}>Keep it</button>
                </>
              )}
            </div>
          )}
          {error && <p role="alert" className="mt-3 text-sm text-loss">{error}</p>}
        </div>
      ) : canManage ? (
        <form className="mt-5 grid gap-3" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
          {source?.config?.reauth_required && (
            <p className="text-sm text-loss">Razorpay stopped accepting the saved key. Enter a new one to resume.</p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm">
              <span className="font-medium">Key ID</span>
              <input className="field" placeholder="rzp_live_…" autoComplete="off" spellCheck={false}
                value={keyId} onChange={(e) => setKeyId(e.target.value)} disabled={busy} />
            </label>
            <label className="grid gap-1.5 text-sm">
              <span className="font-medium">Key Secret</span>
              <input className="field" type="password" autoComplete="new-password" spellCheck={false}
                value={keySecret} onChange={(e) => setKeySecret(e.target.value)} disabled={busy} />
            </label>
          </div>
          <p className="text-xs text-fg2">
            Razorpay Dashboard → Account &amp; Settings → API Keys. The secret is stored encrypted and never shown again.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn-primary whitespace-nowrap" disabled={busy || !keyId.trim() || !keySecret.trim()}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plug className="h-4 w-4" aria-hidden="true" />}
              {busy ? "Checking the key…" : live ? "Save new key" : "Connect Razorpay"}
            </button>
            {replacing && <button type="button" className="btn-quiet" onClick={() => { setReplacing(false); setError(null); }} disabled={busy}>Cancel</button>}
          </div>
          {error && <p role="alert" className="text-sm text-loss">{error}</p>}
        </form>
      ) : (
        <p className="mt-5 text-sm text-fg2">Not connected. Ask the founder to connect Razorpay.</p>
      )}
    </Card>
  );
}
