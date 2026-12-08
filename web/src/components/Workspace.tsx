"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { AppShell } from "./AppShell";
import { AuthLayout } from "./AuthLayout";
import { FeedbackButton } from "./Feedback";

export type Session = {
  workspaceId: string;
  workspaceName: string;
  permissions: Set<string>;
  role: "founder" | "employee";
  roleLabel: string;
  userId: string;
  userName: string;
  email: string;
};
type Context = Session & { rename: (name: string) => void };
const Ctx = createContext<Context | null>(null);

export function useWorkspace() {
  const value = useContext(Ctx);
  if (!value) throw new Error("useWorkspace must be used inside <Workspace>");
  return value;
}

/** For the design preview: provides a made-up session without signing in. */
export function SessionProvider({ value, children }: { value: Session; children: React.ReactNode }) {
  return <Ctx.Provider value={{ ...value, rename: () => {} }}>{children}</Ctx.Provider>;
}

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "no-workspace"; email: string; name: string }
  | { status: "ready"; session: Session };

// supabase-js cannot infer to-one embeds without generated types
type Membership = {
  workspace_id: string;
  role: "founder" | "employee";
  workspaces: { name: string };
  employee_types: { name: string } | null;
};

/** Requires a signed-in user, loads their workspace and permissions, renders the shell. */
export function Workspace({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<State>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const update = (next: State) => {
      if (!cancelled) setState(next);
    };
    (async () => {
      const db = supabase();
      const { data: auth } = await db.auth.getSession();
      const user = auth.session?.user;
      if (!user) {
        // come back here after signing in (e.g. a Shopify connection in progress)
        const here = location.pathname + location.search;
        router.replace(here === "/" ? "/login" : `/login?next=${encodeURIComponent(here)}`);
        return;
      }

      // the platform admin has no company; their home is the admin console
      const admin = await db.from("platform_admins").select("user_id").eq("user_id", user.id).is("revoked_at", null).maybeSingle();
      if (admin.data) {
        router.replace("/admin");
        return;
      }

      const [memberships, profile] = await Promise.all([
        db.from("memberships")
          .select("workspace_id, role, workspaces(name), employee_types(name)")
          .eq("user_id", user.id)
          .eq("status", "active")
          .order("joined_at")
          .limit(1),
        db.from("profiles").select("full_name").eq("id", user.id).maybeSingle(),
      ]);
      if (memberships.error) throw new Error(memberships.error.message);
      const m = memberships.data?.[0] as unknown as Membership | undefined;
      const email = user.email ?? "";
      if (!m) {
        const name = (profile.data?.full_name as string | null) || (user.user_metadata?.full_name as string | undefined) || "";
        return update({ status: "no-workspace", email, name });
      }

      const perms = await db.rpc("my_permissions", { p_workspace_id: m.workspace_id });
      if (perms.error) throw new Error(perms.error.message);
      update({
        status: "ready",
        session: {
          workspaceId: m.workspace_id,
          workspaceName: m.workspaces.name,
          permissions: new Set(perms.data as string[]),
          role: m.role,
          roleLabel: m.role === "founder" ? "Founder" : (m.employee_types?.name ?? "Employee"),
          userId: user.id,
          userName: (profile.data?.full_name as string | null) || email.split("@")[0],
          email,
        },
      });
    })().catch((e: Error) => update({ status: "error", message: e.message }));
    return () => {
      cancelled = true;
    };
  }, [router, attempt]);

  const signOut = async () => {
    await supabase().auth.signOut();
    router.replace("/login");
  };

  if (state.status === "loading") {
    return <p className="grid min-h-screen place-items-center text-fg2">Loading your workspace…</p>;
  }
  if (state.status === "no-workspace") {
    return <Onboarding name={state.name} email={state.email} onCreated={() => setAttempt((a) => a + 1)} onSignOut={signOut} />;
  }
  if (state.status !== "ready") {
    return (
      <div className="mx-auto max-w-md p-8">
        <h1 className="page-title mb-2">Could not load your workspace</h1>
        <p className="mb-4 text-fg2">{state.message}</p>
        <div className="flex gap-2">
          <button className="btn-primary" onClick={() => { setState({ status: "loading" }); setAttempt((a) => a + 1); }}>Try again</button>
          <button className="btn-quiet" onClick={signOut}>Sign out</button>
        </div>
      </div>
    );
  }
  const s = state.session;
  const rename = (userName: string) => setState({ status: "ready", session: { ...s, userName } });
  return (
    <Ctx.Provider value={{ ...s, rename }}>
      <AppShell workspaceName={s.workspaceName} roleLabel={s.roleLabel} userId={s.userId} userName={s.userName}
        email={s.email} permissions={s.permissions} onSignOut={signOut}
        actions={<FeedbackButton workspaceId={s.workspaceId} />}>
        {children}
      </AppShell>
    </Ctx.Provider>
  );
}

/** First sign-in: name the company; the account becomes its founder. */
function Onboarding({ name, email, onCreated, onSignOut }: {
  name: string; email: string; onCreated: () => void; onSignOut: () => void;
}) {
  const [company, setCompany] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error } = await supabase().rpc("create_workspace", { p_name: company });
    if (error) {
      setBusy(false);
      setError(error.message);
    } else onCreated();
  }

  return (
    <AuthLayout title={name ? `Welcome, ${name.split(" ")[0]}` : "Welcome to Founder OS"}
      sub="What is your company called? You can invite your team later."
      footer={<>Signed in as {email}. <button type="button" onClick={onSignOut} className="cursor-pointer font-medium text-primary-text underline-offset-4 hover:underline">Sign out</button></>}>
      <form onSubmit={create} className="card space-y-4">
        <label className="block text-sm font-medium">
          Company name
          <input value={company} onChange={(e) => setCompany(e.target.value)} required maxLength={120} autoFocus
            autoComplete="organization" placeholder="Acme Naturals Pvt Ltd" className="field mt-1 w-full" />
        </label>
        {error && <p role="alert" className="text-sm text-loss">{error}</p>}
        <button className="btn-primary w-full" disabled={busy || !company.trim()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {busy ? "Setting up your company…" : "Create my company"}
        </button>
        <p className="text-xs text-fg2">You will be its founder, with access to everything. Standard expense categories are set up for you.</p>
      </form>
    </AuthLayout>
  );
}

/** Shown on a page the user's role cannot open (for example a direct link). */
export function NoAccess({ what }: { what: string }) {
  return <p className="card text-fg2">Your role does not include {what}. Ask a founder of this company if you need it.</p>;
}
