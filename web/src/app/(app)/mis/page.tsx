"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { AnalyticsFilters } from "@/components/AnalyticsFilters";
import { MisView } from "@/components/MisView";
import { Note, Page, PageHead } from "@/components/kit";
import { NoAccess, useWorkspace } from "@/components/Workspace";
import { loadMis } from "@/lib/mis";
import { CHANNELS, filtersQuery, parseFilters, type Channel, type Filters } from "@/lib/period";
import { useLoad } from "@/lib/useLoad";

function Mis() {
  const { workspaceId, permissions } = useWorkspace();
  const params = useSearchParams();
  const [filters, setFilters] = useState<Filters>(() => parseFilters(new URLSearchParams(params.toString())));
  // The MIS needs orders, shipments and the ledger.
  const allowed = permissions.has("dashboards.read") && ["finance.read", "sales.read", "logistics.read"].every((p) => permissions.has(p));
  const query = filtersQuery(filters);

  // Keep the address in step with the filters, so a reload or a shared link opens the same view.
  useEffect(() => {
    const next = `/mis?${query}`;
    if (location.pathname + location.search !== next) history.replaceState(history.state, "", next);
  }, [query]);

  const result = useLoad(`${workspaceId}|${query}`, () =>
    allowed ? loadMis(workspaceId, filters) : Promise.reject(new Error("no access")), { keep: true });

  return (
    <Page>
      <PageHead title="MIS" sub="Is the business profitable at the operating level? Net revenue down to EBITDA.">
        <AnalyticsFilters value={filters} onChange={setFilters} />
      </PageHead>
      {!allowed ? <NoAccess what="the MIS" /> : (
        <>
          {!result && <Note>Adding up the figures…</Note>}
          {result?.error && <Note tone="error">Could not load the figures: {result.error}</Note>}
          {result?.data && (
            <div className={`transition-opacity duration-300 ${result.stale ? "opacity-60" : ""}`} aria-busy={result.stale}>
              <MisView key={result.key} data={result.data}
                onChannel={(id) => CHANNELS.some((c) => c.id === id) && setFilters({ ...filters, channel: id as Channel })} />
            </div>
          )}
        </>
      )}
    </Page>
  );
}

export default function MisPage() {
  return (
    <Suspense>
      <Mis />
    </Suspense>
  );
}
