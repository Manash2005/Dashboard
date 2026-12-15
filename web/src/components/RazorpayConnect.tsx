"use client";

import { CreditCard, ExternalLink, KeyRound, Loader2, Plug } from "lucide-react";
import { useEffect, useState } from "react";
import { Card, CardTitle } from "@/components/kit";
import { supabase } from "@/lib/supabase";
import type { SyncSource } from "@/lib/sync";

export type RazorpaySource = SyncSource & {
  display_name: string;
  config: (SyncSource["config"] & { connected_via?: string; key_id?: string; mode?: string; account_id?: string }) | null;
};

async function bearer() {
  const { data } = await supabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Your session ended. Sign in again.");
  return `Bearer ${token}`;
}

/** The Razorpay source that holds (or held) access, if any. Upload-only ones are not it. */
export function razorpayConnection<T extends RazorpaySource>(sources: T[]): T | null {
  const ours = sources.filter((s) => s.kind === "razorpay" && (s.credentials_ref || s.config?.connected_via));
  return ours.find((s) => s.status !== "disconnected") ?? ours[0] ?? null;
}

/**
 * Connect Razorpay. One click ("Connect with Razorpay", OAuth) when the server has the partner app's
 * keys; otherwise, or by choice, the founder pastes the Key ID and Key Secret from their dashboard,
 * which the server checks with Razorpay before keeping them in Vault.
 */
export function RazorpayCard({ workspaceId, canManage, source, syncLine, onChanged }: {
  workspaceId: string;
  canManage: boolean;
  source: RazorpaySource | null;
  syncLine: React.ReactNode;
  onChanged: (flash: string) => void;
}) {
  const [oauth, setOauth] = useState<boolean | null>(null);
  const [useKeys, setUseKeys] = useState(false);
  const [keyId, setKeyId] = useState("");
  const [keySecret, setKeySecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    fetch("/api/connect/razorpay/start").then((r) => r.json()).then((b: { oauth?: boolean }) => setOauth(Boolean(b.oauth)))
      .catch(() => setOauth(false));
  }, []);

  const live = source && source.status !== "disconnected" && source.credentials_ref && !source.config?.reauth_required;
  const showKeys = oauth === false || useKeys;

  async function startOAuth() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/connect/razorpay/start", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: await bearer() },
        body: JSON.stringify({ workspaceId }),
      });
      const body = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !body.url) throw new Error(body.error ?? "Could not start the connection.");
      window.location.assign(body.url); // Razorpay's sign-in and approval screen
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start the connection.");
      setBusy(false);
    }
  }

  async function saveKeys() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/connect/razorpay/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: await bearer() },
        body: JSON.stringify({ workspaceId, keyId, keySecret }),
      });
      const body = (await res.json()) as { sourceId?: string; mode?: string; error?: string };
      if (!res.ok || !body.sourceId) throw new Error(body.error ?? "Could not connect Razorpay.");
      setKeyId("");
      setKeySecret("");
      onChanged(body.mode === "test"
        ? "Razorpay connected with test keys: you will see test-mode settlements only."
        : "Razorpay connected. Settlement fees appear after the first sync, within a few minutes.");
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
    else onChanged(source.config?.connected_via === "api_keys"
      ? "Razorpay disconnected and the saved keys deleted. To be safe, regenerate the keys in your Razorpay dashboard."
      : "Razorpay disconnected. The settlements already brought in stay.");
  }

  const via = source?.config?.connected_via === "oauth" ? "connected with Razorpay"
    : source?.config?.connected_via === "api_keys" ? `API key ${source.config.key_id ?? ""}` : "connected";

  return (
    <Card label="Razorpay">
      <div className="flex items-start gap-4">
        <span className="grid h-12 w-12 flex-none place-items-center rounded-2xl bg-primary-tint text-primary-text">
          <CreditCard className="h-6 w-6" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <CardTitle>Razorpay</CardTitle>
          <p className="mt-1 text-sm text-fg2">
            Settlements and the gateway fees Razorpay keeps, for the payment gateway line of your P&amp;L.
            Founder OS only reads; it never takes or refunds a payment.
          </p>
        </div>
      </div>

      {live ? (
        <div className="mt-5 rounded-2xl bg-sunken p-4">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            <span className="h-2 w-2 rounded-full bg-gain" aria-hidden="true" /> Razorpay
            <span className="text-sm font-normal text-fg2">· {via}</span>
            {source?.config?.mode === "test" && <span className="text-sm font-normal text-attention">· test mode</span>}
          </p>
          <div className="mt-2">{syncLine}</div>
          {canManage && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {!confirming ? (
                <button className="btn-quiet btn-sm" onClick={() => setConfirming(true)} disabled={busy}>Disconnect</button>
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
      ) : !canManage ? (
        <p className="mt-5 text-sm text-fg2">Not connected. Ask the founder to connect Razorpay.</p>
      ) : oauth === null ? (
        <p className="mt-5 text-sm text-fg2">Loading…</p>
      ) : (
        <div className="mt-5">
          {source?.config?.reauth_required && (
            <p className="mb-3 text-sm text-loss">Razorpay stopped accepting the saved access. Connect again to resume.</p>
          )}
          {!showKeys ? (
            <>
              <button className="btn-primary" onClick={startOAuth} disabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plug className="h-4 w-4" aria-hidden="true" />}
                Connect with Razorpay
              </button>
              <p className="mt-2 text-xs text-fg2">
                You sign in on Razorpay and approve read-only access, then come straight back.{" "}
                <button className="underline underline-offset-2" onClick={() => setUseKeys(true)}>Use API keys instead</button>
              </p>
            </>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); void saveKeys(); }} className="grid gap-3">
              <ol className="list-decimal space-y-1 pl-5 text-sm text-fg2">
                <li>
                  Open{" "}
                  <a className="inline-flex items-center gap-1 underline underline-offset-2" target="_blank" rel="noreferrer"
                    href="https://dashboard.razorpay.com/app/website-app-settings/api-keys">
                    Razorpay › Account &amp; Settings › API Keys <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>{" "}
                  in live mode.
                </li>
                <li>Generate a key (or regenerate one you no longer use) and copy the Key ID and Key Secret.</li>
                <li>Paste both here. Founder OS checks them with Razorpay and keeps them encrypted.</li>
              </ol>
              <div className="grid gap-2 sm:grid-cols-2">
                <input className="field" placeholder="Key ID (rzp_live_…)" autoComplete="off" spellCheck={false}
                  value={keyId} onChange={(e) => setKeyId(e.target.value)} disabled={busy} aria-label="Razorpay Key ID" />
                <input className="field" type="password" placeholder="Key Secret" autoComplete="new-password" spellCheck={false}
                  value={keySecret} onChange={(e) => setKeySecret(e.target.value)} disabled={busy} aria-label="Razorpay Key Secret" />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button className="btn-primary" disabled={busy || !keyId.trim() || !keySecret.trim()}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <KeyRound className="h-4 w-4" aria-hidden="true" />}
                  Connect Razorpay
                </button>
                {oauth && (
                  <button type="button" className="text-sm text-fg2 underline underline-offset-2" onClick={() => setUseKeys(false)}>
                    Connect with one click instead
                  </button>
                )}
              </div>
              <p className="text-xs text-fg2">
                Razorpay API keys can do more than read, so Founder OS stores them in an encrypted vault, uses them only to
                read settlements, and deletes them when you disconnect.
              </p>
            </form>
          )}
          {error && <p role="alert" className="mt-3 text-sm text-loss">{error}</p>}
        </div>
      )}
    </Card>
  );
}
