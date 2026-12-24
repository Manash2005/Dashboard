"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { AnalyticsFilters } from "@/components/AnalyticsFilters";
import { OrdersView } from "@/components/OrdersView";
import { Note, Page, PageHead } from "@/components/kit";
import { NoAccess, useWorkspace } from "@/components/Workspace";
import { loadOrders } from "@/lib/orders";
import { filtersQuery, parseFilters, type Filters } from "@/lib/period";
import { useLoad } from "@/lib/useLoad";

function Orders() {
  const { workspaceId, permissions } = useWorkspace();
  const params = useSearchParams();
  const [filters, setFilters] = useState<Filters>(() => parseFilters(new URLSearchParams(params.toString())));
  const allowed = permissions.has("sales.read");
  const query = filtersQuery(filters);

  useEffect(() => {
    const next = `/orders?${query}`;
    if (location.pathname + location.search !== next) history.replaceState(history.state, "", next);
  }, [query]);

  const result = useLoad(`${workspaceId}|${query}`, () =>
    allowed ? loadOrders(workspaceId, filters) : Promise.reject(new Error("no access")), { keep: true });

  return (
    <Page>
      <PageHead title="Orders" sub="Every order, with its items, payment and delivery.">
        <AnalyticsFilters value={filters} onChange={setFilters} compare={false} />
      </PageHead>
      {!allowed ? <NoAccess what="orders" /> : (
        <>
          {!result && <Note>Loading the orders…</Note>}
          {result?.error && <Note tone="error">Could not load the orders: {result.error}</Note>}
          {result?.data && (
            <div className={`transition-opacity duration-300 ${result.stale ? "opacity-60" : ""}`} aria-busy={result.stale}>
              <OrdersView key={result.key} data={result.data} />
            </div>
          )}
        </>
      )}
    </Page>
  );
}

export default function OrdersPage() {
  return (
    <Suspense>
      <Orders />
    </Suspense>
  );
}
