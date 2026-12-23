"use client";

// Design preview with made-up figures and no sign-in. Development only.
// Open /preview?page=analytics (or dashboard, transactions).
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { AnalyticsFilters } from "@/components/AnalyticsFilters";
import { AnalyticsView } from "@/components/AnalyticsView";
import { AppShell } from "@/components/AppShell";
import { DashboardView } from "@/components/DashboardView";
import { Page, PageHead } from "@/components/kit";
import { MonthSelect } from "@/components/MonthSelect";
import { TransactionsTable, type TransactionRow } from "@/components/TransactionsTable";
import { SessionProvider, type Session } from "@/components/Workspace";
import type { AnalyticsData, Pnl } from "@/lib/analytics";
import type { DashboardData } from "@/lib/dashboard";
import type { Filters } from "@/lib/period";

const paise = (rupees: number) => Math.round(rupees * 100);
// month, net revenue, EBITDA (rupees): one loss-making month to show the zero line
const months: [string, number, number][] = [
  ["2026-06-01", 560680, 41200], ["2026-07-01", 721669, 88300], ["2026-08-01", 687735, 52100],
  ["2026-09-01", 613834, -23800], ["2026-10-01", 671925, 61900], ["2026-11-01", 643400, 47600],
];

/** A made-up P&L that adds up, from net revenue and EBITDA. */
function fakePnl(net: number, ebitda: number, scale = 1): Pnl {
  const r = (x: number) => paise(x * scale);
  const gst = net * 0.11, disc = net * 0.09, ret = net * 0.06, canc = net * 0.025;
  const cogs = net * 0.34, ship = net * 0.07, travel = net * 0.012;
  const gp = net - cogs, cm1 = gp - ship - travel;
  const rest = cm1 - ebitda;
  const lines: Pnl = {
    gmv: r(net + gst + disc + ret + canc), discounts: r(disc), returns: r(ret), cancellations: r(canc), gst: r(gst),
    net_revenue: r(net), cogs: r(cogs), gross_profit: r(gp), outward_shipping: r(ship), travel_other: r(travel), cm1: r(cm1),
    marketing: r(rest * 0.62), commissions: r(rest * 0.12), payment_gateway: r(rest * 0.11), other_variable: r(rest * 0.08),
    software: r(rest * 0.07), ebitda: r(ebitda), orders: Math.round((net * scale) / 1190), aov: paise(1190),
  };
  lines.cm1_per_order = Math.round(lines.cm1 / Math.max(1, lines.orders));
  lines.gross_margin = gp / net;
  lines.cm1_margin = cm1 / net;
  return lines;
}

const nov = fakePnl(643400, 47600);
const oct = fakePnl(671925, 61900);
const analytics: AnalyticsData = {
  range: { from: "2026-11-01", to: "2026-11-30" },
  comp: { from: "2026-10-01", to: "2026-10-31" },
  trend: { from: "2026-06-01", to: "2026-11-30" },
  compTrend: null,
  channel: "all",
  pnl: { data: { now: nov, then: oct } },
  monthly: { data: { now: months.map(([month, n, e]) => ({ month, lines: fakePnl(n, e) })), then: null } },
  channels: {
    data: ([["shopify", 0.68], ["amazon", 0.14], ["b2b", 0.11], ["offline", 0.07]] as const).map(([id, s]) => ({
      id, now: fakePnl(643400 * s, 0, 1), then: fakePnl(671925 * s, 0, 1),
    })),
  },
  costs: {
    data: {
      now: [["Ads (Meta)", 182000], ["Product purchase", 171000], ["Salaries and contractors", 113000], ["Outbound shipping", 78000],
        ["Ads (Google)", 73400], ["Rent and utilities", 55000], ["Influencer payouts", 32000], ["Sales agent commission", 18000]]
        .map(([label, v]) => ({ category_id: String(label), label: String(label), value: paise(Number(v)) })),
      then: [["Ads (Meta)", 171000], ["Product purchase", 180000], ["Salaries and contractors", 113000], ["Outbound shipping", 81000],
        ["Ads (Google)", 69000], ["Rent and utilities", 55000], ["Influencer payouts", 21000], ["Sales agent commission", 16500]]
        .map(([label, v]) => ({ category_id: String(label), label: String(label), value: paise(Number(v)) })),
    },
  },
  marketing: {
    data: {
      now: [
        { platform: "meta", spend: paise(182000), revenue: paise(452000), new_customers: 392, roas: 2.48, cac: paise(464) },
        { platform: "google", spend: paise(73400), revenue: paise(171000), new_customers: 141, roas: 2.33, cac: paise(521) },
        { platform: "other", spend: paise(32000), revenue: 0, new_customers: 0, roas: 0, cac: 0 },
      ],
      then: [
        { platform: "meta", spend: paise(171000), revenue: paise(448000), new_customers: 401, roas: 2.62, cac: paise(426) },
        { platform: "google", spend: paise(69000), revenue: paise(150000), new_customers: 130, roas: 2.17, cac: paise(531) },
        { platform: "other", spend: paise(21000), revenue: 0, new_customers: 0, roas: 0, cac: 0 },
      ],
    },
  },
  checkout: { data: { now: { recovery_rate: 0.18, abandoned_checkout_value: paise(96400) }, then: { recovery_rate: 0.21, abandoned_checkout_value: paise(88100) } } },
  couriers: {
    data: {
      now: [
        { courier: "shadowfax", shipments: 312, rto_rate: 0.121, cost_per_shipment: paise(74.2), cod_pending: paise(118000) },
        { courier: "delhivery", shipments: 221, rto_rate: 0.084, cost_per_shipment: paise(69.1), cod_pending: paise(64000) },
        { courier: "velocity", shipments: 108, rto_rate: 0.097, cost_per_shipment: paise(66.5), cod_pending: paise(30000) },
      ],
      then: [
        { courier: "shadowfax", shipments: 330, rto_rate: 0.109, cost_per_shipment: paise(75.0), cod_pending: paise(98000) },
        { courier: "delhivery", shipments: 205, rto_rate: 0.088, cost_per_shipment: paise(70.3), cod_pending: paise(60000) },
        { courier: "velocity", shipments: 97, rto_rate: 0.101, cost_per_shipment: paise(67.2), cod_pending: paise(30000) },
      ],
    },
  },
  cash: { data: months.map(([month, n, e], i) => ({ month, cash_in: paise(n * 1.02), cash_out: paise(n * 1.02 - e + (i % 2 ? 40000 : -60000)), value: paise(e - (i % 2 ? 40000 : -60000)) })) },
};

const logisticsTiles = [
  { key: "rto_rate", value: 0.104, previous: 0.097 },
  { key: "shipping_cost_per_order", value: paise(70.4), previous: paise(71.2) },
  { key: "cod_pending", value: paise(212000), previous: paise(188000) },
];

const dashboard: DashboardData = {
  finance: {
    tiles: [
      { key: "net_revenue", value: nov.net_revenue, previous: oct.net_revenue },
      { key: "gross_profit", value: nov.gross_profit, previous: oct.gross_profit },
      { key: "ebitda", value: nov.ebitda, previous: oct.ebitda },
      { key: "net_cash_flow", value: paise(-139200), previous: paise(-81400) },
    ],
    revenue: months.map(([month, n]) => ({ month, value: paise(n) })),
    revenueLabel: "Net revenue",
    uncategorized: 13,
    toPay: 2,
    toMove: 0,
    unreconciled: 41,
    payments: [
      { id: "p1", name: "Shopify subscription", amount_minor: 249900, cadence: "monthly", next_due_on: "2026-12-03" },
      { id: "p2", name: "Office rent", amount_minor: 5500000, cadence: "monthly", next_due_on: "2026-12-05" },
      { id: "p3", name: "Google Workspace (3 seats)", amount_minor: 138000, cadence: "monthly", next_due_on: "2026-12-07" },
      { id: "p4", name: "Zoho Books", amount_minor: 199900, cadence: "monthly", next_due_on: "2026-12-12" },
    ],
  },
  logistics: { tiles: logisticsTiles },
};

const txn = (id: string, d: string, amt: number, dir: "in" | "out", desc: string, cs: TransactionRow["category_status"], rs: TransactionRow["reconciliation_status"], cat?: string, vendor?: string): TransactionRow => ({
  id, occurred_on: d, amount_minor: paise(amt), direction: dir, description: desc, external_ref: `REF-${id}`,
  notes: null, created_via: "import", category_id: null, category_status: cs, reconciliation_status: rs, channel: "common", event_name: null, payment_status: "paid", paid_on: d, suggested_category_id: null, stock_purchase: null, categories: cat ? { name: cat } : null, vendors: vendor ? { name: vendor } : null,
  payment_method_id: null, payment_methods: null,
});
const ledger: TransactionRow[] = [
  txn("a1", "2026-11-30", 48125, "in", "Razorpay settlement 28 Nov", "rule", "unmatched", "Product sales", "Razorpay"),
  txn("a2", "2026-11-28", 1840, "out", "POS 4821 DMART", "uncategorized", "unmatched"),
  txn("a3", "2026-11-27", 21400, "out", "Shadowfax freight Nov wk4", "rule", "unmatched", "Outbound shipping", "Shadowfax"),
  txn("a4", "2026-11-26", 3200, "out", "AMAZON PAY INDIA", "suggested", "unmatched", undefined, "Amazon"),
  { ...txn("a8", "2026-11-24", 18000, "out", "Influencer reel, Nov drop", "confirmed", "ignored", "Influencer payouts", "Riya Kapoor"), created_via: "manual", notes: "Paid by UPI from the founder's account" },
  txn("a5", "2026-11-22", 6500, "out", "UPI/rahul.k@okaxis/Nov", "uncategorized", "unmatched"),
  txn("a6", "2026-11-14", 12000, "in", "IMPS from 9988xxxx", "uncategorized", "unmatched"),
  txn("a7", "2026-11-05", 55000, "out", "NEFT KORAMANGALA OFFICES Nov 26", "rule", "matched", "Rent and utilities", "Koramangala Offices LLP"),
];

const session: Session = {
  workspaceId: "preview", workspaceName: "Sample company", permissions: new Set([
    "dashboards.read", "finance.read", "invoices.read", "logistics.read", "marketing.read", "sales.read",
  ]),
  role: "founder", roleLabel: "Design preview, made-up figures", userId: "u1", userName: "Aarav Mehta", email: "aarav@sample.test",
};

function AnalyticsPreview() {
  const [f, setF] = useState<Filters>({ period: "2026-11", compare: "prev", channel: "all" });
  return (
    <Page>
      <PageHead title="Analytics" sub="Profit from GMV to EBITDA, what drives it, and how it moves.">
        <AnalyticsFilters value={f} onChange={setF} />
      </PageHead>
      <AnalyticsView data={analytics} />
    </Page>
  );
}

function Body({ page }: { page: string }) {
  switch (page) {
    case "dashboard":
      return <Page><PageHead title="Dashboard" sub="Hello Aarav. The month at a glance, and what needs you."><MonthSelect value="2026-11-01" onChange={() => {}} /></PageHead><DashboardView data={dashboard} month="2026-11-01" /></Page>;
    case "transactions":
      return <Page><PageHead title="Transactions" sub="Every bank and payout line for the month, and costs added by hand."><MonthSelect value="2026-11-01" onChange={() => {}} /></PageHead><TransactionsTable rows={ledger} onEdit={() => {}} onDelete={() => {}} /></Page>;
    default:
      return <AnalyticsPreview />;
  }
}

export function Preview() {
  const page = useSearchParams().get("page") ?? "analytics";
  return (
    <SessionProvider value={session}>
      <AppShell workspaceName={session.workspaceName} roleLabel={session.roleLabel} userId="u1" userName={session.userName}
        email={session.email} permissions={session.permissions} onSignOut={() => {}}
        path={`/${page}`} linkFor={(h) => `/preview?page=${h.slice(1)}`}>
        <Body key={page} page={page} />
      </AppShell>
    </SessionProvider>
  );
}
