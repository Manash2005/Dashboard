"use client";

import { ClipboardPaste, ExternalLink, Loader2, Truck } from "lucide-react";
import { useRef, useState } from "react";
import { Card, CardTitle } from "@/components/kit";
import { CourierSpend } from "@/components/CourierSpend";
import { ShippingEstimate } from "@/components/ShippingEstimate";
import { RemittanceUpload } from "@/components/RemittanceUpload";
import { cleanKey, looksLikeKey, type Courier } from "@/lib/couriers";
import { supabase } from "@/lib/supabase";
import type { SyncSource } from "@/lib/sync";

export type CourierSource = SyncSource & {
  config: (SyncSource["config"] & { connected_via?: string; key_hint?: string; pickup_pincode?: string; parcel_weight_kg?: number }) | null;
};

/** The source this card manages: the one with saved access, else one connected here before. */
export function courierConnection<T extends CourierSource>(sources: T[], kind: string): T | null {
  const ours = sources.filter((s) => s.kind === kind && (s.credentials_ref || s.config?.connected_via === "api_key"));
  return ours.find((s) => s.status !== "disconnected") ?? ours[0] ?? null;
}

/**
 * Connect a courier in three clicks: open the courier's key page, copy, "Paste and connect".
 * The server checks the key with the courier before keeping it in Vault.
 */
export function CourierCard({ courier, workspaceId, canManage, loading, source, syncLine, onChanged }: {
  courier: Courier;
  workspaceId: string;
  canManage: boolean;
  loading: boolean;
  source: CourierSource | null;
  syncLine: React.ReactNode;
  onChanged: (flash: string) => void;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { kind, name, keyName } = courier;
  const live = source && source.status !== "disconnected" && source.credentials_ref && !source.config?.reauth_required;

  async function connect(raw: string) {
    const clean = cleanKey(raw);
    setError(null);
    if (!looksLikeKey(clean)) {
      setError(`That does not look like a ${name} ${keyName}. Copy it again.`);
      return;
    }
    setBusy(true);
    try {
      const { data } = await supabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("Your session ended. Sign in again.");
      const res = await fetch("/api/connect/courier", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ workspaceId, courier: kind, key: clean }),
      });
      const body = (await res.json().catch(() => ({}))) as { sourceId?: string; shipments?: number | null; error?: string };
      if (!res.ok || !body.sourceId) throw new Error(body.error ?? `Could not connect ${name}.`);
      setKey("");
      const found = body.shipments ? ` ${body.shipments.toLocaleString("en-IN")} shipments found.` : "";
      onChanged(`${name} connected.${found} The first sync starts within 5 minutes.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : `Could not connect ${name}.`);
    } finally {
      setBusy(false);
    }
  }

  /** One click: read the copied key. Browsers that refuse leave the founder to paste it in the box. */
  async function pasteAndConnect() {
    if (key.trim()) return connect(key);
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      /* not allowed */
    }
    if (text.trim()) return connect(text);
    setError(`Paste the ${keyName} in the box.`);
    input.current?.focus();
  }

  async function disconnect() {
    if (!source) return;
    setBusy(true);
    const { error } = await supabase().rpc("source_disconnect", { p_source_id: source.id });
    setBusy(false);
    setConfirming(false);
    if (error) setError(error.message);
    else onChanged(`${name} disconnected and the saved ${keyName} deleted. The shipments already brought in stay.`);
  }

  return (
    <Card label={name}>
      <div className="flex items-start gap-4">
        <span className="grid h-12 w-12 flex-none place-items-center rounded-2xl bg-primary-tint text-primary-text">
          <Truck className="h-6 w-6" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <CardTitle>{name}</CardTitle>
          <p className="mt-1 text-sm text-fg2">{courier.about} Founder OS only reads; it never books or cancels a shipment.</p>
        </div>
      </div>

      {loading ? (
        <p className="mt-5 text-sm text-fg2">Loading…</p>
      ) : live ? (
        <div className="mt-5 rounded-2xl bg-sunken p-4">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            <span className="h-2 w-2 rounded-full bg-gain" aria-hidden="true" /> Connected
            {source.config?.key_hint && <span className="text-sm font-normal text-fg2">{keyName} ending {source.config.key_hint}</span>}
          </p>
          <div className="mt-2">{syncLine}</div>
          {courier.limits && <p className="mt-3 text-xs text-fg2">{courier.limits}</p>}
          {canManage && courier.estimates && (
            <>
              <ShippingEstimate key={`${source.config?.pickup_pincode}`} courier={courier} sourceId={source.id}
                pincode={source.config?.pickup_pincode} weight={source.config?.parcel_weight_kg} onSaved={onChanged} />
              <CourierSpend courier={courier} workspaceId={workspaceId} sourceId={source.id} onSaved={onChanged} />
              <RemittanceUpload courier={courier} workspaceId={workspaceId} onSaved={onChanged} />
            </>
          )}
          {canManage && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {!confirming ? (
                <button className="btn-quiet btn-sm" onClick={() => setConfirming(true)} disabled={busy}>Disconnect</button>
              ) : (
                <>
                  <span className="text-sm text-fg2">Stop syncing {name}?</span>
                  <button className="btn-danger btn-sm" onClick={disconnect} disabled={busy}>Disconnect</button>
                  <button className="btn-quiet btn-sm" onClick={() => setConfirming(false)} disabled={busy}>Keep it</button>
                </>
              )}
            </div>
          )}
        </div>
      ) : canManage ? (
        <form className="mt-5" onSubmit={(e) => { e.preventDefault(); void pasteAndConnect(); }}>
          {source?.config?.reauth_required && (
            <p className="mb-3 text-sm text-loss">{name} stopped accepting the saved {keyName}; it may have expired. Paste a new one to resume.</p>
          )}
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-fg2">
            <li>
              <a className="inline-flex items-center gap-1 font-medium text-primary-text underline underline-offset-2"
                href={courier.keyUrl} target="_blank" rel="noreferrer">
                Open {name} <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </li>
            {courier.steps.map((s) => <li key={s}>{s}</li>)}
          </ol>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <input ref={input} type="password" className="field w-full min-w-0 sm:flex-1" placeholder={`${name} ${keyName}`}
              aria-label={`${name} ${keyName}`} autoComplete="off" spellCheck={false} value={key} disabled={busy}
              onChange={(e) => setKey(e.target.value)}
              onPaste={(e) => {
                const text = e.clipboardData.getData("text");
                if (!text.trim() || key) return; // editing what is there: leave it to the button
                e.preventDefault();
                setKey(text.trim());
                void connect(text);
              }} />
            <button className="btn-primary whitespace-nowrap" disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ClipboardPaste className="h-4 w-4" aria-hidden="true" />}
              {busy ? `Checking with ${name}…` : key.trim() ? "Connect" : "Paste and connect"}
            </button>
          </div>
          <p className="mt-2 text-xs text-fg2">
            Checked with {name}, then kept encrypted and deleted when you disconnect.
          </p>
        </form>
      ) : (
        <p className="mt-5 text-sm text-fg2">Not connected. Ask the founder to connect {name}.</p>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-loss">{error}</p>}
    </Card>
  );
}
