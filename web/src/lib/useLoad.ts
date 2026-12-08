"use client";

import { useEffect, useState } from "react";

/**
 * Runs `load` whenever `key` changes and keeps only the latest answer, so a
 * slow earlier request never overwrites a newer one. With `keep`, the last
 * answer stays on screen (marked `stale`) while the next one loads, so a
 * refresh after an edit does not flash a loading state.
 */
export function useLoad<T>(key: string, load: () => Promise<T>, opts?: { keep?: boolean }) {
  const [result, setResult] = useState<{ key: string; data?: T; error?: string; stale?: boolean }>();
  useEffect(() => {
    let cancelled = false;
    load()
      .then((data) => !cancelled && setResult({ key, data }))
      .catch((e: Error) => !cancelled && setResult({ key, error: e.message }));
    return () => {
      cancelled = true;
    };
    // `load` is recreated every render; `key` says when its inputs changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (result?.key === key) return result;
  return opts?.keep && result?.data !== undefined ? { ...result, stale: true } : undefined;
}
