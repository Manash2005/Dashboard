"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AuthLayout, MIN_PASSWORD, authMessage } from "@/components/AuthLayout";
import { supabase } from "@/lib/supabase";

export default function Signup() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function signUp(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email")).trim();
    const password = String(form.get("password"));
    const fullName = String(form.get("name")).trim();
    if (password.length < MIN_PASSWORD) {
      setError(`Use at least ${MIN_PASSWORD} characters for your password.`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { data, error } = await supabase().auth.signUp({
        email,
        password,
        options: { data: { full_name: fullName }, emailRedirectTo: `${location.origin}/` },
      });
      if (error) throw error;
      // with "confirm email" on, Supabase returns no session (and an empty identities list
      // when the address is already registered, so nobody learns which emails exist)
      if (data.session) router.replace("/");
      else {
        setSentTo(email);
        setBusy(false);
      }
    } catch (err) {
      setError(authMessage(err, "Could not create the account. Try again."));
      setBusy(false);
    }
  }

  if (sentTo) {
    return (
      <AuthLayout title="Check your email" sub={`We sent a link to ${sentTo}. Open it to finish creating your account.`}
        footer={<Link href="/login" className="font-medium text-primary-text underline-offset-4 hover:underline">Back to sign in</Link>}>
        <p className="card text-sm text-fg2">Nothing arrived after a few minutes? Check spam, or sign up again with the same email.</p>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Create your account" sub="Set up your company in a minute. No card needed."
      footer={<>Already have an account? <Link href="/login" className="font-medium text-primary-text underline-offset-4 hover:underline">Sign in</Link></>}>
      <form onSubmit={signUp} method="post" className="card space-y-4">
        <label className="block text-sm font-medium">
          Your name
          <input name="name" required autoComplete="name" maxLength={120} className="field mt-1 w-full" />
        </label>
        <label className="block text-sm font-medium">
          Work email
          <input name="email" type="email" required autoComplete="email" className="field mt-1 w-full" />
        </label>
        <label className="block text-sm font-medium">
          Password
          <input name="password" type="password" required minLength={MIN_PASSWORD} autoComplete="new-password"
            aria-describedby="pw-hint" className="field mt-1 w-full" />
          <span id="pw-hint" className="mt-1 block text-xs font-normal text-fg2">At least {MIN_PASSWORD} characters.</span>
        </label>
        {error && <p role="alert" className="text-sm text-loss">{error}</p>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? "Creating your account…" : "Create account"}</button>
      </form>
    </AuthLayout>
  );
}
