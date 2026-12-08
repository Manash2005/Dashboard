"use client";

import { useState } from "react";
import { DashboardView } from "@/components/DashboardView";
import { GetStarted } from "@/components/GetStarted";
import { Note, Page, PageHead } from "@/components/kit";
import { MonthSelect } from "@/components/MonthSelect";
import { NoAccess, useWorkspace } from "@/components/Workspace";
import { loadDashboard } from "@/lib/dashboard";
import { lastCompletedMonth } from "@/lib/format";
import { useLoad } from "@/lib/useLoad";

export default function Dashboard() {
  const { workspaceId, permissions, userName } = useWorkspace();
  const [month, setMonth] = useState(() => lastCompletedMonth());
  const allowed = permissions.has("dashboards.read");
  const result = useLoad(`${workspaceId}|${month}`, () =>
    allowed ? loadDashboard(workspaceId, permissions, month) : Promise.reject(new Error("no access")));

  return (
    <Page>
      <PageHead title="Dashboard" sub={`Hello ${userName.split(" ")[0]}. The month at a glance, and what needs you.`}>
        <MonthSelect value={month} onChange={setMonth} />
      </PageHead>
      {!allowed ? <NoAccess what="dashboards" /> : (
        <>
          {permissions.has("sources.read") && <GetStarted workspaceId={workspaceId} canConnect={permissions.has("sources.manage")} />}
          {!result && <Note>Adding up the month…</Note>}
          {result?.error && <Note tone="error">Could not load the dashboard: {result.error}</Note>}
          {result?.data && <DashboardView key={month} data={result.data} month={month} />}
        </>
      )}
    </Page>
  );
}
