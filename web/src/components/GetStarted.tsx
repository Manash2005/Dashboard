"use client";

import { ArrowRight, Plug } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

/** Shown to a founder whose company has nothing connected yet, so a new account never opens on a blank page. */
export function GetStarted({ workspaceId, canConnect }: { workspaceId: string; canConnect: boolean }) {
  const [empty, setEmpty] = useState(false);
  useEffect(() => {
    let live = true;
    supabase().from("sources").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId)
      .then(({ count, error }) => { if (live) setEmpty(!error && count === 0); });
    return () => { live = false; };
  }, [workspaceId]);
  if (!empty) return null;
  return (
    <section className="card mb-5 flex flex-col gap-4 sm:flex-row sm:items-center" aria-labelledby="get-started-h">
      <span className="grid h-12 w-12 flex-none place-items-center rounded-full bg-primary-tint text-primary-text">
        <Plug className="h-5 w-5" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 id="get-started-h" className="font-semibold">Connect your store to fill this in</h2>
        <p className="mt-0.5 text-sm text-fg2">
          {canConnect
            ? "Nothing is connected yet, so sales figures stay at zero; costs you add on Transactions still count. Connect Shopify and your orders start flowing in."
            : "Nothing is connected yet. Ask a founder to connect the store."}
        </p>
      </div>
      {canConnect && (
        <Link href="/connections" className="btn-primary flex-none">
          Connect Shopify <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      )}
    </section>
  );
}
