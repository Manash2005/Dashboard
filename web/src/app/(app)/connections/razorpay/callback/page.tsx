"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Page, PageHead } from "@/components/kit";
import { supabase } from "@/lib/supabase";

/** Razorpay sends the founder back here after they approve. Finishes the connection on the server. */
export default function RazorpayCallback() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const query = location.search.replace(/^\?/, "");
    // take Razorpay's one-time code out of the address bar and history
    history.replaceState(history.state, "", "/connections/razorpay/callback");
    (async () => {
      try {
        const { data } = await supabase().auth.getSession();
        const token = data.session?.access_token;
        if (!token) throw new Error("Your session ended. Sign in and connect again.");
        const res = await fetch("/api/connect/razorpay/callback", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ query }),
        });
        const body = (await res.json().catch(() => ({}))) as { sourceId?: string; error?: string };
        if (!res.ok || !body.sourceId) throw new Error(body.error ?? "The connection did not finish.");
        router.replace("/connections?connected=Razorpay");
      } catch (e) {
        setError(e instanceof Error ? e.message : "The connection did not finish.");
      }
    })();
  }, [router]);

  return (
    <Page>
      <PageHead title="Connecting Razorpay" />
      <div className="card max-w-xl">
        {error ? (
          <>
            <p role="alert" className="text-loss">{error}</p>
            <Link href="/connections" className="btn-primary mt-4 inline-flex">Back to Connections</Link>
          </>
        ) : (
          <p className="flex items-center gap-2 text-fg2" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Finishing the connection with Razorpay…
          </p>
        )}
      </div>
    </Page>
  );
}
