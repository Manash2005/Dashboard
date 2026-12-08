"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AuthLayout, authMessage } from "@/components/AuthLayout";
import { safeNext } from "@/lib/safe-next";
import { supabase } from "@/lib/supabase";

export default function Login() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function signIn(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      const { error } = await supabase().auth.signInWithPassword({
        email: String(form.get("email")).trim(),
        password: String(form.get("password")),
      });
      if (error) throw error;
      router.replace(safeNext());
    } catch (err) {
      setError(authMessage(err, "Sign-in failed. Try again."));
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Close the month, not the spreadsheet." sub="Sign in to see where your money went."
      footer={<>New to Founder OS? <Link href="/signup" className="font-medium text-primary-text underline-offset-4 hover:underline">Create an account</Link></>}>
      <form onSubmit={signIn} method="post" className="card space-y-4">
        <label className="block text-sm font-medium">
          Email
          <input name="email" type="email" required autoComplete="email" className="field mt-1 w-full" />
        </label>
        <label className="block text-sm font-medium">
          <span className="flex items-baseline justify-between">
            Password
            <Link href="/forgot-password" className="text-xs font-normal text-fg2 underline-offset-4 hover:text-fg1 hover:underline">Forgot password?</Link>
          </span>
          <input name="password" type="password" required autoComplete="current-password" className="field mt-1 w-full" />
        </label>
        {error && <p role="alert" className="text-sm text-loss">{error}</p>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </AuthLayout>
  );
}
