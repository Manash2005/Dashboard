"use client";

import { AnimatePresence, motion } from "motion/react";
import { Check, Loader2, Plug, RefreshCw, Store } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { Card, CardTitle, Note, Page, PageHead } from "@/components/kit";
import { CsvUploads } from "@/components/CsvUploads";
import { RazorpayCard, type RazorpaySource } from "@/components/RazorpayCard";
import { NoAccess, useWorkspace } from "@/components/Workspace";
import { normalizeShop } from "@/lib/shopify";
import { supabase } from "@/lib/supabase";
import { everyLabel, latestRuns, syncView, type SyncRun, type SyncSource, type SyncView } from "@/lib/sync";
import { useLoad } from "@/lib/useLoad";

type Source = SyncSource & {
  display_name: string;
  config: (SyncSource["config"] & { shop?: string; connected_via?: string; key_id?: string; mode?: string }) | null;
};

const DOT: Record<SyncView["tone"], string> = {
  ok: "bg-gain", busy: "bg-primary animate-pulse", warn: "bg-attention", bad: "bg-loss", idle: "bg-fg3",
};

const KIND_LABEL: Record<string, string> = {
  shopify: "Shopify", razorpay: "Razorpay", velocity: "Velocity", delhivery: "Delhivery", shadowfax: "Shadowfax",
  meta_ads: "Meta Ads", google_ads: "Google Ads", bank_csv: "Bank statement", workbook: "MIS workbook",
};

async function bearer() {
  const { data } = await supabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Your session ended. Sign in again.");
  return `Bearer ${token}`;
}

/** A source's sync state, its schedule, and (for the founder) Sync now. */
function SyncLine({ s, view, canManage, onSync, pending, align = "left" }: {
  s: Source; view: SyncView; canManage: boolean; onSync: (id: string) => void; pending: boolean; align?: "left" | "right";
}) {
  const every = everyLabel(s);
  return (
    <span className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 ${align === "right" ? "sm:justify-end" : ""}`}>
      <span className="flex items-center gap-1.5 text-sm text-fg2">
        <span className={`h-2 w-2 flex-none rounded-full ${DOT[view.tone]}`} aria-hidden="true" />
        <span className={view.tone === "bad" ? "text-loss" : view.tone === "warn" ? "text-attention" : ""}>{view.text}</span>
      </span>
      {every && s.status !== "disconnected" && <span className="text-xs text-fg2">{every}</span>}
      {canManage && view.canSync && (
        <button className="btn-quiet btn-sm" onClick={() => onSync(s.id)} disabled={pending}>
          {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          Sync now
        </button>
      )}
    </span>
  );
}

function ConnectionsPage() {
  const { workspaceId, permissions } = useWorkspace();
  const params = useSearchParams();
  const canSee = permissions.has("sources.read");
  const canManage = permissions.has("sources.manage");
  const [version, setVersion] = useState(0);
  const [shopInput, setShopInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const autoStarted = useRef(false);

  const [syncing, setSyncing] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const loaded = useLoad(JSON.stringify([workspaceId, version]), async () => {
    const db = supabase();
    const [src, runs] = await Promise.all([
      db.from("sources")
        .select("id, kind, display_name, status, credentials_ref, last_synced_at, config")
        .eq("workspace_id", workspaceId)
        .order("created_at")
        .order("display_name")
        .order("id"),
      db.from("sync_runs")
        .select("source_id, status, started_at, finished_at, error_code")
        .eq("workspace_id", workspaceId)
        .order("started_at", { ascending: false })
        .limit(300),
    ]);
    if (src.error) throw new Error(src.error.message);
    if (runs.error) throw new Error(runs.error.message);
    return { sources: (src.data ?? []) as Source[], runs: latestRuns((runs.data ?? []) as SyncRun[]) };
  }, { keep: true });
  const sources = loaded && { error: loaded.error, data: loaded.data?.sources };
  const runs = loaded?.data?.runs;
  const view = (s: Source) => syncView(s, runs?.get(s.id));

  const shopify = sources?.data?.find((s) => s.kind === "shopify" && s.config?.connected_via === "oauth") ?? null;
  const shopifyLive = shopify && shopify.status !== "disconnected" && !shopify.config?.reauth_required;
  // the workspace's Razorpay source: the one connected in the app, else any (e.g. loaded from CSV)
  const razorpayAll = (sources?.data ?? []).filter((s) => s.kind === "razorpay");
  const razorpay = razorpayAll.find((s) => s.status !== "disconnected" && s.config?.key_id)
    ?? razorpayAll.find((s) => s.config?.connected_via === "api_key") ?? null;
  const others = (sources?.data ?? []).filter((s) => s.id !== shopify?.id && s.id !== razorpay?.id);

  // while a sync is queued or running, refresh every few seconds so the page shows it finish
  const views = (sources?.data ?? []).map(view);
  const live = views.some((v) => v.live === "fast") ? "fast" : views.some((v) => v.live === "slow") ? "slow" : null;
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setVersion((v) => v + 1), live === "fast" ? 5000 : 60000);
    return () => clearInterval(t);
  }, [live]);

  async function requestSync(id: string) {
    setSyncError(null);
    setSyncing(id);
    const { error } = await supabase().rpc("source_request_sync", { p_source_id: id });
    setSyncing(null);
    if (error) setSyncError(`Could not start the sync: ${error.message}`);
    else setVersion((v) => v + 1);
  }

  async function connect(raw: string) {
    setError(null);
    const shop = normalizeShop(raw);
    if (!shop) {
      setError("Enter your store name, for example yourstore or yourstore.myshopify.com.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/connect/shopify/start", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: await bearer() },
        body: JSON.stringify({ workspaceId, shop }),
      });
      const body = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !body.url) throw new Error(body.error ?? "Could not start the connection.");
      window.location.assign(body.url); // Shopify's approval screen
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start the connection.");
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!shopify) return;
    setBusy(true);
    const { error } = await supabase().rpc("source_disconnect", { p_source_id: shopify.id });
    setBusy(false);
    setConfirming(false);
    if (error) setError(error.message);
    else {
      setFlash("Shopify disconnected. The orders already brought in stay.");
      setVersion((v) => v + 1);
    }
  }

  // Back from Shopify, or arriving from Shopify's own install button.
  useEffect(() => {
    const connected = params.get("connected");
    const install = params.get("install");
    if (connected) setFlash(`Connected to ${connected}. Orders appear after the first sync.`);
    if (install && canManage && !autoStarted.current) {
      autoStarted.current = true;
      setShopInput(install);
      void connect(install);
    }
    if (connected || install) history.replaceState(history.state, "", "/connections");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, canManage]);

  if (!canSee) return <Page><PageHead title="Connections" /><NoAccess what="connected sources" /></Page>;

  return (
    <Page>
      <PageHead title="Connections" sub="Bring your numbers in automatically, so nobody types them twice." />

      <div role="status" aria-live="polite" className="empty:hidden">
        <AnimatePresence>
          {flash && (
            <motion.p initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              className="mb-4 flex items-center gap-2 rounded-xl bg-gain-tint px-4 py-2.5 text-sm text-gain">
              <Check className="h-4 w-4" aria-hidden="true" /> {flash}
            </motion.p>
          )}
        </AnimatePresence>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <Card label="Shopify">
          <div className="flex items-start gap-4">
            <span className="grid h-12 w-12 flex-none place-items-center rounded-2xl bg-primary-tint text-primary-text">
              <Store className="h-6 w-6" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <CardTitle>Shopify</CardTitle>
              <p className="mt-1 text-sm text-fg2">
                Orders from your website, offline events, Amazon and B2B, with discounts, GST, returns and cost of goods.
                Read-only: Founder OS never changes your store.
              </p>
            </div>
          </div>

          {!sources ? (
            <p className="mt-5 text-sm text-fg2">Loading…</p>
          ) : shopifyLive ? (
            <div className="mt-5 rounded-2xl bg-sunken p-4">
              <p className="flex items-center gap-2 font-medium">
                <span className="h-2 w-2 rounded-full bg-gain" aria-hidden="true" /> {shopify!.config?.shop}
              </p>
              <div className="mt-2">
                <SyncLine s={shopify!} view={view(shopify!)} canManage={canManage} onSync={requestSync} pending={syncing === shopify!.id} />
              </div>
              {canManage && (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  {!confirming ? (
                    <button className="btn-quiet btn-sm" onClick={() => setConfirming(true)} disabled={busy}>Disconnect</button>
                  ) : (
                    <>
                      <span className="text-sm text-fg2">Stop syncing this store?</span>
                      <button className="btn-danger btn-sm" onClick={disconnect} disabled={busy}>Disconnect</button>
                      <button className="btn-quiet btn-sm" onClick={() => setConfirming(false)} disabled={busy}>Keep it</button>
                    </>
                  )}
                </div>
              )}
            </div>
          ) : canManage ? (
            <form className="mt-5" onSubmit={(e) => { e.preventDefault(); void connect(shopInput); }}>
              {shopify?.config?.reauth_required && (
                <p className="mb-3 text-sm text-loss">Shopify stopped accepting the saved access for {shopify.config.shop}. Connect again to resume.</p>
              )}
              <label htmlFor="shop" className="text-sm font-medium">Your Shopify store</label>
              <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
                <input id="shop" className="field min-w-0 flex-1" placeholder="yourstore.myshopify.com" autoComplete="off"
                  spellCheck={false} value={shopInput} onChange={(e) => setShopInput(e.target.value)} disabled={busy}
                  aria-describedby="shop-hint" />
                <button className="btn-primary whitespace-nowrap" disabled={busy || !shopInput.trim()}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plug className="h-4 w-4" aria-hidden="true" />}
                  {shopify?.config?.reauth_required ? "Reconnect" : "Connect Shopify"}
                </button>
              </div>
              <p id="shop-hint" className="mt-2 text-xs text-fg2">
                The name in your Shopify admin address. You will approve access on Shopify, then come straight back.
              </p>
              {error && <p role="alert" className="mt-3 text-sm text-loss">{error}</p>}
            </form>
          ) : (
            <p className="mt-5 text-sm text-fg2">Not connected. Ask the founder to connect the store.</p>
          )}
          {shopifyLive && error && <p role="alert" className="mt-3 text-sm text-loss">{error}</p>}
        </Card>

        <Card label="How it works">
          <CardTitle>How connecting works</CardTitle>
          <ol className="mt-3 space-y-3 text-sm text-fg2">
            {[
              "Type your store name and select Connect Shopify.",
              "Shopify asks you to approve read-only access, like signing in with Google.",
              "You come back here. Orders start syncing within 5 minutes, then every hour; nothing to export or upload.",
            ].map((t, i) => (
              <li key={i} className="flex gap-3">
                <span className="grid h-6 w-6 flex-none place-items-center rounded-full bg-primary-tint text-xs font-semibold text-primary-text">{i + 1}</span>
                <span>{t}</span>
              </li>
            ))}
          </ol>
          <p className="mt-4 flex items-center gap-1.5 text-xs text-fg2">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> You can disconnect any time; the data already synced stays.
          </p>
        </Card>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <RazorpayCard workspaceId={workspaceId} source={razorpay as RazorpaySource | null} canManage={canManage}
          loading={!sources}
          syncLine={razorpay && <SyncLine s={razorpay} view={view(razorpay)} canManage={canManage} onSync={requestSync} pending={syncing === razorpay.id} />}
          onChanged={(text) => { setFlash(text); setVersion((v) => v + 1); }} />
        <Card label="Razorpay setup">
          <CardTitle>Connecting Razorpay</CardTitle>
          <ol className="mt-3 space-y-3 text-sm text-fg2">
            {[
              "In Razorpay, open Account & Settings → API Keys. Use the key you already have; generating a new one replaces the old key everywhere it is used.",
              "Paste the Key ID and Key Secret here. Founder OS checks them with Razorpay before saving.",
              "Settlements sync within 5 minutes, then every 6 hours. Razorpay's fees land on the P&L's payment gateway line.",
            ].map((t, i) => (
              <li key={i} className="flex gap-3">
                <span className="grid h-6 w-6 flex-none place-items-center rounded-full bg-primary-tint text-xs font-semibold text-primary-text">{i + 1}</span>
                <span>{t}</span>
              </li>
            ))}
          </ol>
        </Card>
      </div>

      {sources?.error && <div className="mt-5"><Note tone="error">Could not load your sources: {sources.error}</Note></div>}
      {syncError && <div className="mt-5"><Note tone="error">{syncError}</Note></div>}

      {others.length > 0 && (
        <section className="mt-8" aria-labelledby="other-sources">
          <h2 id="other-sources" className="section-title mb-3">Other sources</h2>
          <ul className="card divide-y divide-border p-0">
            {others.map((s) => (
              <li key={s.id} className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{s.display_name}</span>
                  <span className="text-xs text-fg2">{KIND_LABEL[s.kind] ?? s.kind}</span>
                </span>
                <SyncLine s={s} view={view(s)} canManage={canManage} onSync={requestSync} pending={syncing === s.id} align="right" />
              </li>
            ))}
          </ul>
        </section>
      )}

      <CsvUploads />
    </Page>
  );
}

export default function Connections() {
  return (
    <Suspense>
      <ConnectionsPage />
    </Suspense>
  );
}
