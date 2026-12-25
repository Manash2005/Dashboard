"use client";

import { useState } from "react";
import { DashboardView } from "@/components/DashboardView";
import { GetStarted } from "@/components/GetStarted";
import { Note, Page, PageHead } from "@/components/kit";
import { MonthSelect } from "@/components/MonthSelect";
import { PayoutCheck } from "@/components/PayoutCheck";
import { NoAccess, useWorkspace } from "@/components/Workspace";
import { loadDashboard } from "@/lib/dashboard";
import { currentMonth } from "@/lib/format";
import { useLoad } from "@/lib/useLoad";

export default function Dashboard() {
  const { workspaceId, permissions, userName } = useWorkspace();
  const [month, setMonth] = useState(() => currentMonth());
  const allowed = permissions.has("dashboards.read");
  const [version, setVersion] = useState(0);
  const result = useLoad(`${workspaceId}|${month}|${version}`, () =>
    allowed ? loadDashboard(workspaceId, permissions, month).then((data) => ({ month, data })) : Promise.reject(new Error("no access")), { keep: true });

  return (
    <Page>
      <PageHead title="Dashboard" sub={`Hello ${userName.split(" ")[0]}. The month at a glance, and what needs you.`}>
        <MonthSelect value={month} onChange={setMonth} />
      </PageHead>
      {!allowed ? <NoAccess what="dashboards" /> : (
        <>
          {permissions.has("sources.read") && <GetStarted workspaceId={workspaceId} canConnect={permissions.has("sources.manage")} />}
          {permissions.has("logistics.write") && <PayoutCheck workspaceId={workspaceId} onChanged={() => setVersion((v) => v + 1)} />}
          {!result?.error && result?.data?.month !== month && <Note>Adding up the month…</Note>}
          {result?.error && <Note tone="error">Could not load the dashboard: {result.error}</Note>}
          {result?.data?.month === month && <DashboardView key={month} data={result.data.data} month={month} />}
        </>
      )}
    </Page>
  );
}
