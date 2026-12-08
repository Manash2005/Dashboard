"use client";

import Link from "next/link";
import { useState } from "react";
import { AuthLayout, authMessage } from "@/components/AuthLayout";
import { supabase } from "@/lib/supabase";

export default function ForgotPassword() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get("email")).trim();
    setBusy(true);
    setError("");
    const { error } = await supabase().auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/reset-password` });
    setBusy(false);
    if (error) setError(authMessage(error, "Could not send the email. Try again."));
    else setSentTo(email);
  }

  const back = <Link href="/login" className="font-medium text-primary-text underline-offset-4 hover:underline">Back to sign in</Link>;
  if (sentTo) {
    return (
      <AuthLayout title="Check your email" sub={`If ${sentTo} has an account, a link to choose a new password is on its way.`} footer={back}>
        <p className="card text-sm text-fg2">The link works once and expires after an hour. Nothing arrived? Check spam, or write to the Founder OS team.</p>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Forgot your password?" sub="Enter your email and we will send you a link to choose a new one." footer={back}>
      <form onSubmit={send} method="post" className="card space-y-4">
        <label className="block text-sm font-medium">
          Email
          <input name="email" type="email" required autoComplete="email" className="field mt-1 w-full" />
        </label>
        {error && <p role="alert" className="text-sm text-loss">{error}</p>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? "Sending…" : "Send the link"}</button>
      </form>
    </AuthLayout>
  );
}
