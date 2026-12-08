"use client";

import { useEffect } from "react";
import { Mark } from "@/components/Logo";

/** Any page that throws while rendering lands here instead of a blank screen. */
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <main className="grid min-h-[100dvh] place-items-center p-6">
      <div className="panel w-full max-w-md rounded-[26px] p-8 text-center">
        <div className="mb-4 flex justify-center"><Mark size={40} /></div>
        <h1 className="page-title mb-2">Something went wrong</h1>
        <p className="mb-6 text-fg2">
          The page hit an error. Trying again usually works; if it keeps happening, tell us with the Feedback button.
          {error.digest && <span className="mt-2 block font-mono text-xs text-fg3">Reference {error.digest}</span>}
        </p>
        <div className="flex justify-center gap-2">
          <button type="button" className="btn-primary" onClick={reset}>Try again</button>
          <a className="btn-quiet" href="/">Go home</a>
        </div>
      </div>
    </main>
  );
}
