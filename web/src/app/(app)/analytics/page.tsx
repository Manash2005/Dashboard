"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { AnalyticsFilters } from "@/components/AnalyticsFilters";
import { AnalyticsView } from "@/components/AnalyticsView";
import { Note, Page, PageHead } from "@/components/kit";
import { NoAccess, useWorkspace } from "@/components/Workspace";
import { loadAnalytics } from "@/lib/analytics";
import { filtersQuery, parseFilters, type Filters } from "@/lib/period";
import { useLoad } from "@/lib/useLoad";

function Analytics() {
  const { workspaceId, permissions } = useWorkspace();
  const params = useSearchParams();
  const [filters, setFilters] = useState<Filters>(() => parseFilters(new URLSearchParams(params.toString())));
  const allowed = permissions.has("dashboards.read");
  const query = filtersQuery(filters);

  // Keep the address in step with the filters, so a reload or a shared link opens the same view.
  useEffect(() => {
    const next = `/analytics?${query}`;
    if (location.pathname + location.search !== next) history.replaceState(history.state, "", next);
  }, [query]);

  const result = useLoad(`${workspaceId}|${query}`, () =>
    allowed ? loadAnalytics(workspaceId, permissions, filters) : Promise.reject(new Error("no access")), { keep: true });

  return (
    <Page>
      <PageHead title="Analytics" sub="Profit from GMV to EBITDA, what drives it, and how it moves.">
        <AnalyticsFilters value={filters} onChange={setFilters} />
      </PageHead>
      {!allowed ? <NoAccess what="dashboards" /> : (
        <>
          {!result && <Note>Adding up the figures…</Note>}
          {result?.error && <Note tone="error">Could not load the figures: {result.error}</Note>}
          {result?.data && (
            <div className={`transition-opacity duration-300 ${result.stale ? "opacity-60" : ""}`} aria-busy={result.stale}>
              <AnalyticsView key={result.key} data={result.data} />
            </div>
          )}
        </>
      )}
    </Page>
  );
}

export default function AnalyticsPage() {
  return (
    <Suspense>
      <Analytics />
    </Suspense>
  );
}
