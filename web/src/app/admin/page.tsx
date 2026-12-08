"use client";

import { MotionConfig, motion } from "motion/react";
import { Loader2, LogOut, Moon, RefreshCw, Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { E_OUT, E_P4, Page, PageHead, Segmented } from "@/components/kit";
import { Mark } from "@/components/Logo";
import { ChartCard, DataTable, type Table } from "@/components/viz";
import { ago } from "@/lib/sync";
import { supabase } from "@/lib/supabase";
import { useTheme } from "@/lib/theme";

/**
 * The developer's console. Reads only public.admin_overview(), which draws on the admin.*
 * views: who signed up, who is active, how syncs and imports are doing, and feedback.
 * Never a company's money, descriptions or files.
 */

type Workspace = {
  id: string; name: string; status: string; plan: string; created_at: string; founders: number; employees: number;
  sources: number; transaction_rows: number; failed_syncs_7d: number; last_activity_at: string | null;
};
type User = {
  id: string; email: string | null; full_name: string | null; created_at: string; last_seen_at: string | null;
  is_platform_admin: boolean; active_workspaces: number; logins_30d: number; failed_logins_7d: number;
};
type Membership = { id: string; workspace_name: string; user_id: string; email: string | null; role: string; employee_type: string | null; status: string };
type Daily = { day: string; active_users: number; logins: number; failed_logins: number; failures: number };
type SyncSummary = { source_kind: string; runs: number; succeeded: number; failed: number; last_run_at: string; median_duration_s: number | null };
type SyncFailure = { id: string; workspace_name: string | null; source_kind: string; status: string; error_code: string | null; started_at: string };
type Import = { id: string; workspace_name: string | null; status: string; mime_type: string | null; created_at: string; rows_read: number | null; rows_imported: number | null; row_errors: number | null; error_code: string | null };
type Feedback = { id: string; created_at: string; status: "new" | "read" | "done"; page: string | null; message: string; email: string | null; workspace_name: string | null };
type Overview = {
  generated_at: string; workspaces: Workspace[]; users: User[]; memberships: Membership[]; daily: Daily[];
  sync_summary: SyncSummary[]; sync_failures: SyncFailure[]; imports: Import[]; feedback: Feedback[];
};

type Tab = "overview" | "feedback" | "companies" | "users" | "syncs";
const DAY = 24 * 3600 * 1000;
const num = (n: number | null | undefined) => (n ?? 0).toLocaleString("en-IN");
const when = (iso: string | null | undefined) => (iso ? ago(iso) : "never");
const date = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

export default function AdminPage() {
  const router = useRouter();
  const { dark, setPref } = useTheme();
  const [state, setState] = useState<"checking" | "denied" | "ready">("checking");
  const [email, setEmail] = useState("");
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<Tab>("overview");

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase().rpc("admin_overview");
    setLoading(false);
    if (error) setError(error.message);
    else {
      setError("");
      setData(data as Overview);
    }
  }, []);

  useEffect(() => {
    (async () => {
      const db = supabase();
      const { data: auth } = await db.auth.getSession();
      const user = auth.session?.user;
      if (!user) return router.replace("/login?next=%2Fadmin");
      setEmail(user.email ?? "");
      const admin = await db.from("platform_admins").select("user_id").eq("user_id", user.id).is("revoked_at", null).maybeSingle();
      if (!admin.data) return setState("denied");
      setState("ready");
      await load();
    })();
  }, [router, load]);

  const signOut = async () => {
    await supabase().auth.signOut();
    router.replace("/login");
  };

  async function setFeedback(id: string, status: Feedback["status"]) {
    setData((d) => d && { ...d, feedback: d.feedback.map((f) => (f.id === id ? { ...f, status } : f)) });
    const { error } = await supabase().rpc("admin_set_feedback_status", { p_id: id, p_status: status });
    if (error) {
      setError(error.message);
      void load();
    }
  }

  if (state === "checking") return <p className="grid min-h-[100dvh] place-items-center text-fg2">Loading the admin console…</p>;
  if (state === "denied") {
    return (
      <div className="mx-auto max-w-md p-8">
        <h1 className="page-title mb-2">Admins only</h1>
        <p className="mb-4 text-fg2">{email} is not a Founder OS admin.</p>
        <div className="flex gap-2">
          <a className="btn-primary" href="/">Go to my company</a>
          <button className="btn-quiet" onClick={signOut}>Sign out</button>
        </div>
      </div>
    );
  }

  const newFeedback = data?.feedback.filter((f) => f.status === "new").length ?? 0;
  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-[100rem] flex-col gap-2.5 p-2.5 sm:gap-[14px] sm:p-[14px]">
        <header className="panel flex items-center gap-3 rounded-[22px] p-2.5 sm:rounded-[26px] sm:px-4 sm:py-3">
          <Mark size={34} />
          <div className="min-w-0">
            <p className="font-semibold leading-tight">Founder OS admin</p>
            <p className="truncate text-[13px] text-fg2">{email}</p>
          </div>
          <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
            <button type="button" className="btn-quiet btn-sm" onClick={() => void load()} disabled={loading}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button type="button" onClick={() => setPref(dark ? "light" : "dark")} aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
              className="grid h-10 w-10 cursor-pointer place-items-center rounded-full bg-surface">
              {dark ? <Sun className="h-5 w-5" strokeWidth={1.8} /> : <Moon className="h-5 w-5" strokeWidth={1.8} />}
            </button>
            <button type="button" className="btn-quiet btn-sm" onClick={signOut}>
              <LogOut className="h-4 w-4" aria-hidden="true" /><span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>

        <main aria-labelledby="page-title" className="panel min-w-0 flex-1 rounded-[22px] px-2.5 pb-10 pt-6 sm:rounded-[26px] sm:px-[22px]">
          <Page>
            <PageHead title="Admin" sub={data ? `Sign-ups, activity, sync health and feedback. Updated ${ago(data.generated_at)}.` : "Loading…"}>
              <Segmented label="Section" value={tab} onChange={setTab} options={[
                { id: "overview", label: "Overview" },
                { id: "feedback", label: newFeedback ? `Feedback (${newFeedback})` : "Feedback" },
                { id: "companies", label: "Companies" },
                { id: "users", label: "Users" },
                { id: "syncs", label: "Syncs & imports" },
              ]} />
            </PageHead>
            {error && <p role="alert" className="card mb-4 text-sm text-loss">Could not load: {error}</p>}
            {!data ? (
              <p className="card text-sm text-fg2">Loading…</p>
            ) : tab === "overview" ? (
              <OverviewTab data={data} onTab={setTab} />
            ) : tab === "feedback" ? (
              <FeedbackTab items={data.feedback} onStatus={setFeedback} />
            ) : tab === "companies" ? (
              <TableCard title="Companies" sub={`${data.workspaces.length} in total`} table={{
                columns: ["Company", "Created", "Founders", "Team", "Sources", "Ledger rows", "Failed syncs (7d)", "Last active", "Status"],
                rows: data.workspaces.map((w) => [w.name, date(w.created_at), num(w.founders), num(w.employees), num(w.sources),
                  num(w.transaction_rows), num(w.failed_syncs_7d), when(w.last_activity_at), w.status]),
              }} />
            ) : tab === "users" ? (
              <UsersTab users={data.users} memberships={data.memberships} />
            ) : (
              <SyncsTab data={data} />
            )}
          </Page>
        </main>
      </div>
    </MotionConfig>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="card">
      <p className="text-sm text-fg2">{label}</p>
      <p className="mt-1 font-display text-[32px] leading-none tracking-[-0.03em] tabular-nums">{value}</p>
      {note && <p className="mt-2 text-xs text-fg3">{note}</p>}
    </div>
  );
}

function OverviewTab({ data, onTab }: { data: Overview; onTab: (t: Tab) => void }) {
  const now = Date.now();
  const founders = data.users.filter((u) => !u.is_platform_admin);
  const signups7 = founders.filter((u) => now - new Date(u.created_at).getTime() < 7 * DAY).length;
  const today = new Date().toISOString().slice(0, 10);
  const activeToday = data.daily.find((d) => d.day === today)?.active_users ?? 0;
  const failed7 = data.sync_summary.reduce((s, r) => s + r.failed, 0);
  const runs7 = data.sync_summary.reduce((s, r) => s + r.runs, 0);
  const newFeedback = data.feedback.filter((f) => f.status === "new").length;
  const recent = founders.slice(0, 6);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-6">
        <Stat label="Companies" value={num(data.workspaces.length)} />
        <Stat label="Users" value={num(founders.length)} note="Not counting admins" />
        <Stat label="New sign-ups" value={num(signups7)} note="Last 7 days" />
        <Stat label="Active today" value={num(activeToday)} note="Signed in today" />
        <Stat label="Failed syncs" value={num(failed7)} note={runs7 ? `of ${num(runs7)} runs, last 7 days` : "No runs in 7 days"} />
        <Stat label="New feedback" value={num(newFeedback)} note={newFeedback ? "Waiting to be read" : "All read"} />
      </div>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <ChartCard title="People signing in" sub="Distinct users per day, last 30 days" table={{
          columns: ["Day", "Active users", "Logins", "Failed logins"],
          rows: data.daily.map((d) => [date(d.day), num(d.active_users), num(d.logins), num(d.failed_logins)]),
        }}>
          <DayBars days={data.daily} />
        </ChartCard>
        <section className="card" aria-labelledby="recent-h">
          <div className="flex items-center justify-between">
            <h2 id="recent-h" className="font-semibold">Latest sign-ups</h2>
            <button className="btn-quiet btn-sm" onClick={() => onTab("users")}>All users</button>
          </div>
          {recent.length === 0 ? <p className="mt-3 text-sm text-fg2">Nobody yet.</p> : (
            <ul className="mt-3 divide-y divide-border">
              {recent.map((u) => (
                <li key={u.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{u.full_name || u.email}</span>
                    <span className="block truncate text-xs text-fg2">{u.email}</span>
                  </span>
                  <span className="flex-none text-xs text-fg2">{ago(u.created_at)}{u.active_workspaces ? "" : " · no company yet"}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

/** Daily active users: one forest series, the hovered day labelled. */
function DayBars({ days }: { days: Daily[] }) {
  const id = useId();
  const series = useMemo(() => {
    const byDay = new Map(days.map((d) => [d.day, d.active_users]));
    return Array.from({ length: 30 }, (_, i) => {
      const d = new Date(Date.now() - (29 - i) * DAY).toISOString().slice(0, 10);
      return { day: d, value: byDay.get(d) ?? 0 };
    });
  }, [days]);
  const [sel, setSel] = useState(series.length - 1);
  const max = Math.max(1, ...series.map((s) => s.value));
  const cur = series[sel];
  return (
    <div className="mt-8">
      <ol className="grid h-[170px] items-end gap-[3px]" style={{ gridTemplateColumns: `repeat(${series.length}, minmax(0, 1fr))` }}>
        {series.map((s, i) => (
          <li key={s.day} className="relative h-full">
            <button type="button" aria-label={`${date(s.day)}: ${s.value} active`} aria-pressed={i === sel}
              onPointerEnter={() => setSel(i)} onFocus={() => setSel(i)} onClick={() => setSel(i)}
              className="absolute inset-0 flex cursor-pointer items-end">
              {s.value === 0 ? (
                <span className="h-[3px] w-full rounded-full bg-[var(--chart-grid)]" />
              ) : (
                <motion.span initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ duration: 0.8, ease: E_P4, delay: 0.15 + i * 0.015 }}
                  style={{ height: `${(s.value / max) * 100}%`, originY: 1 }}
                  className={`w-full min-h-1.5 rounded-t-[4px] ${i === sel ? "bg-primary-strong dark:bg-[var(--forest-400)]" : "bg-[var(--chart-1)] opacity-80"}`} />
              )}
            </button>
          </li>
        ))}
      </ol>
      <div className="mt-2 flex justify-between text-xs text-fg3" aria-hidden="true">
        <span>{date(series[0].day)}</span><span>Today</span>
      </div>
      <motion.p key={`${id}-${sel}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2, ease: E_OUT }}
        className="mt-3 text-[13px] text-fg2" aria-live="polite">
        <span className="font-semibold text-fg1">{date(cur.day)}</span> {cur.value} {cur.value === 1 ? "person" : "people"} signed in
      </motion.p>
    </div>
  );
}

function FeedbackTab({ items, onStatus }: { items: Feedback[]; onStatus: (id: string, s: Feedback["status"]) => void }) {
  const [show, setShow] = useState<"open" | "all">("open");
  const list = show === "open" ? items.filter((f) => f.status !== "done") : items;
  return (
    <div className="space-y-4">
      <Segmented label="Show" value={show} onChange={setShow} options={[{ id: "open", label: "Open" }, { id: "all", label: "All" }]} />
      {list.length === 0 ? <p className="card text-sm text-fg2">{show === "open" ? "Nothing open. Inbox zero." : "No feedback yet."}</p> : (
        <ul className="space-y-3">
          {list.map((f) => (
            <li key={f.id} className={`card ${f.status === "new" ? "ring-1 ring-primary/40" : ""}`}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg2">
                {f.status === "new" && <span className="pill bg-primary-tint text-primary-text">New</span>}
                {f.status === "done" && <span className="pill bg-sunken">Done</span>}
                <span className="font-medium text-fg1">{f.email ?? "unknown"}</span>
                {f.workspace_name && <span>{f.workspace_name}</span>}
                {f.page && <span className="font-mono">{f.page}</span>}
                <span>{ago(f.created_at)}</span>
              </div>
              <p className="mt-2 whitespace-pre-wrap text-[15px]">{f.message}</p>
              <div className="mt-3 flex gap-2">
                {f.status === "new" && <button className="btn-quiet btn-sm" onClick={() => onStatus(f.id, "read")}>Mark read</button>}
                {f.status !== "done" && <button className="btn-quiet btn-sm" onClick={() => onStatus(f.id, "done")}>Done</button>}
                {f.status === "done" && <button className="btn-quiet btn-sm" onClick={() => onStatus(f.id, "read")}>Reopen</button>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function UsersTab({ users, memberships }: { users: User[]; memberships: Membership[] }) {
  const companies = new Map<string, string[]>();
  for (const m of memberships) {
    if (m.status !== "active") continue;
    companies.set(m.user_id, [...(companies.get(m.user_id) ?? []), `${m.workspace_name} (${m.role === "founder" ? "founder" : m.employee_type ?? "team"})`]);
  }
  return (
    <TableCard title="Users" sub={`${users.length} accounts`} table={{
      columns: ["Email", "Name", "Signed up", "Last seen", "Logins (30d)", "Failed logins (7d)", "Companies"],
      rows: users.map((u) => [u.email ?? "", u.full_name ?? "", date(u.created_at), when(u.last_seen_at), num(u.logins_30d),
        num(u.failed_logins_7d), u.is_platform_admin ? "Admin" : (companies.get(u.id)?.join(", ") || "None yet")]),
    }} />
  );
}

function SyncsTab({ data }: { data: Overview }) {
  return (
    <div className="space-y-5">
      <TableCard title="Syncs by source, last 7 days" table={{
        columns: ["Source", "Runs", "Succeeded", "Failed", "Median time", "Last run"],
        rows: data.sync_summary.map((s) => [s.source_kind, num(s.runs), num(s.succeeded), num(s.failed),
          s.median_duration_s == null ? "" : `${Math.round(s.median_duration_s)} s`, when(s.last_run_at)]),
      }} empty="No syncs ran in the last 7 days." />
      <TableCard title="Recent failed syncs" sub="Error codes only; the message stays with the company" table={{
        columns: ["Company", "Source", "Status", "Error code", "When"],
        rows: data.sync_failures.map((f) => [f.workspace_name ?? "", f.source_kind, f.status, f.error_code ?? "", when(f.started_at)]),
      }} empty="No failures in the last 7 days." />
      <TableCard title="Recent imports" table={{
        columns: ["Company", "Status", "Type", "Rows read", "Imported", "Errors", "Error code", "When"],
        rows: data.imports.map((i) => [i.workspace_name ?? "", i.status, i.mime_type ?? "", num(i.rows_read), num(i.rows_imported),
          num(i.row_errors), i.error_code ?? "", when(i.created_at)]),
      }} empty="No imports yet." />
    </div>
  );
}

function TableCard({ title, sub, table, empty = "Nothing yet." }: { title: string; sub?: string; table: Table; empty?: string }) {
  return (
    <section className="card" aria-label={title}>
      <h2 className="font-semibold">{title}</h2>
      {sub && <p className="mt-0.5 text-[13px] text-fg3">{sub}</p>}
      {table.rows.length ? <DataTable table={table} /> : <p className="mt-3 text-sm text-fg2">{empty}</p>}
    </section>
  );
}
