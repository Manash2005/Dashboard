"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AuthLayout, MIN_PASSWORD, authMessage } from "@/components/AuthLayout";
import { supabase } from "@/lib/supabase";

/**
 * The link in the reset email lands here. supabase-js reads the one-time session from the
 * link itself (detectSessionInUrl) and signals PASSWORD_RECOVERY; then the user picks a password.
 */
export default function ResetPassword() {
  const router = useRouter();
  const [ready, setReady] = useState<"checking" | "yes" | "no">("checking");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const db = supabase();
    const { data: sub } = db.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" || (session && event === "SIGNED_IN")) setReady("yes");
    });
    // the link may already have been read before this effect ran
    const t = setTimeout(async () => {
      const { data } = await db.auth.getSession();
      setReady((r) => (r === "yes" ? r : data.session ? "yes" : "no"));
    }, 800);
    return () => {
      clearTimeout(t);
      sub.subscription.unsubscribe();
    };
  }, []);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get("password"));
    if (password.length < MIN_PASSWORD) return setError(`Use at least ${MIN_PASSWORD} characters.`);
    if (password !== String(form.get("confirm"))) return setError("The two passwords do not match.");
    setBusy(true);
    setError("");
    const { error } = await supabase().auth.updateUser({ password });
    if (error) {
      setBusy(false);
      setError(authMessage(error, "Could not save the password. Try again."));
    } else router.replace("/");
  }

  if (ready === "no") {
    return (
      <AuthLayout title="This link has expired" sub="Password links work once and for an hour. Ask for a new one."
        footer={<Link href="/login" className="font-medium text-primary-text underline-offset-4 hover:underline">Back to sign in</Link>}>
        <Link href="/forgot-password" className="btn-primary w-full">Send a new link</Link>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Choose a new password">
      {ready === "checking" ? (
        <p className="card text-sm text-fg2">Checking your link…</p>
      ) : (
        <form onSubmit={save} method="post" className="card space-y-4">
          <label className="block text-sm font-medium">
            New password
            <input name="password" type="password" required minLength={MIN_PASSWORD} autoComplete="new-password" className="field mt-1 w-full" />
          </label>
          <label className="block text-sm font-medium">
            Type it again
            <input name="confirm" type="password" required minLength={MIN_PASSWORD} autoComplete="new-password" className="field mt-1 w-full" />
          </label>
          {error && <p role="alert" className="text-sm text-loss">{error}</p>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? "Saving…" : "Save and sign in"}</button>
        </form>
      )}
    </AuthLayout>
  );
}
