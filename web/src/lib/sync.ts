/**
 * How a source's sync state reads on the Connections page. The schedule itself lives in the
 * database (private.sync_interval, public.connector_due_sources); SYNC_EVERY mirrors its defaults
 * for display only.
 */

export type SyncRun = {
  source_id: string;
  status: "running" | "success" | "partial" | "failed";
  started_at: string;
  finished_at: string | null;
  error_code: string | null;
};

export type SyncSource = {
  id: string;
  kind: string;
  status: "active" | "paused" | "error" | "disconnected";
  credentials_ref: string | null;
  last_synced_at: string | null;
  config: { reauth_required?: boolean; sync_requested_at?: string; sync_every_minutes?: number } | null;
};

/** Minutes between scheduled syncs per kind (import-only kinds are absent). */
export const SYNC_EVERY: Record<string, number> = {
  shopify: 60, velocity: 180, delhivery: 180, shadowfax: 180, razorpay: 360, meta_ads: 360, google_ads: 360,
};

/** The worker runs every 5 minutes (Railway cron), so a queued sync can wait that long plus
 *  the run ahead of it. Not picked up within this long means the worker is not running. */
const WORKER_LATE_MS = 20 * 60 * 1000;

export type SyncView = {
  tone: "ok" | "busy" | "warn" | "bad" | "idle";
  text: string;
  /** "Sync now" makes sense */
  canSync: boolean;
  /** refresh the page: often while a sync runs or is queued, rarely while no worker answers */
  live: "fast" | "slow" | false;
};

export function everyLabel(s: SyncSource): string | null {
  const own = Number(s.config?.sync_every_minutes);
  const mins = Number.isInteger(own) && own > 0 ? Math.min(Math.max(own, 15), 10080) : SYNC_EVERY[s.kind];
  if (!mins) return null;
  if (mins % 60 === 0) return mins === 60 ? "Syncs every hour" : `Syncs every ${mins / 60} hours`;
  return `Syncs every ${mins} minutes`;
}

export function ago(iso: string, now = Date.now()): string {
  const mins = Math.round((now - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

const FAILURE: Record<string, string> = {
  missing_credentials: "No saved access for this source.",
  auth: "The service refused the saved access.",
  network: "The service could not be reached.",
  throttled: "The service was too busy.",
  abandoned: "The last sync stopped part-way.",
  query_cost: "The service refused a request as too large.",
  access_denied: "Shopify did not allow this app to read some data. Check the app's permissions in Shopify.",
  ip_blocked: "Shopify refused this computer's address. Add it to the app's IP allowlist.",
};

/** Failures the next scheduled run can fix on its own. */
const NEEDS_PERSON = new Set(["missing_credentials", "auth", "reauth_required", "config", "access_denied", "ip_blocked"]);

export function syncView(s: SyncSource, run: SyncRun | undefined, now = Date.now()): SyncView {
  const scheduled = Boolean(SYNC_EVERY[s.kind] || s.config?.sync_every_minutes) && Boolean(s.credentials_ref);
  if (s.status === "disconnected") return { tone: "idle", text: "Disconnected", canSync: false, live: false as const };
  if (s.status === "paused") return { tone: "idle", text: "Paused", canSync: false, live: false as const };
  if (s.config?.reauth_required) return { tone: "bad", text: "Needs reconnecting", canSync: false, live: false as const };

  const last = s.last_synced_at ? `Last synced ${ago(s.last_synced_at, now)}` : null;
  if (!scheduled) return { tone: "idle", text: last ?? "Added by upload", canSync: false, live: false as const };

  if (run?.status === "running" && now - new Date(run.started_at).getTime() < 2 * 3600 * 1000) {
    return { tone: "busy", text: "Syncing now…", canSync: false, live: "fast" as const };
  }
  const requested = s.config?.sync_requested_at;
  if (requested && (!run || new Date(requested) > new Date(run.started_at))) {
    const late = now - new Date(requested).getTime() > WORKER_LATE_MS;
    return late
      ? { tone: "warn", text: "Waiting for the sync service to start", canSync: false, live: "slow" as const }
      : { tone: "busy", text: "Sync queued, starts within 5 minutes", canSync: false, live: "fast" as const };
  }
  if (run && run.status !== "success") {
    const code = run.error_code ?? "";
    const why = FAILURE[code] ?? (code.startsWith("http_5") ? FAILURE.network : "The last sync failed.");
    const next = NEEDS_PERSON.has(code) ? "" : " Retrying automatically.";
    const partial = run.status === "partial" ? "Some data came in. " : "";
    return { tone: "bad", text: `${partial}${why}${next}${last ? ` ${last}.` : ""}`, canSync: true, live: false as const };
  }
  if (!run) return { tone: "busy", text: last ? `${last} · next sync soon` : "First sync coming up", canSync: true, live: false as const };
  return { tone: "ok", text: last ?? `Synced ${ago(run.finished_at ?? run.started_at, now)}`, canSync: true, live: false as const };
}

/** The newest run per source from a list ordered newest first. */
export function latestRuns(runs: SyncRun[]): Map<string, SyncRun> {
  const out = new Map<string, SyncRun>();
  for (const r of runs) if (!out.has(r.source_id)) out.set(r.source_id, r);
  return out;
}
