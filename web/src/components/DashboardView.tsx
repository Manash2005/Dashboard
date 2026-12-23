"use client";

import { motion } from "motion/react";
import { CalendarClock, ReceiptText } from "lucide-react";
import Link from "next/link";
import { useId } from "react";
import type { DashboardData, Payment } from "@/lib/dashboard";
import { addMonths, currentMonth, dayLabel, money, moneyExact, moneyShort, monthLabel, percent } from "@/lib/format";
import type { Tile } from "@/lib/overview";
import { Card, CardTitle, cardV, CornerLink, E_INOUT, rowV } from "./kit";
import { StatTile } from "./StatTile";
import { ChartCard, MonthBars } from "./viz";

const CADENCE: Record<Payment["cadence"], string> = { weekly: "Weekly", monthly: "Monthly", quarterly: "Quarterly", yearly: "Yearly" };

/** Six months of net revenue, in the shared pill-bar chart that Analytics uses too. */
function RevenueBars({ data, month, label, style }: {
  data: { month: string; value: number }[];
  month: string;
  label: string;
  style?: React.CSSProperties;
}) {
  return (
    <ChartCard title={`${label}, last 6 months`} style={style}
      table={{ columns: ["Month", label], rows: data.map((d) => [monthLabel(d.month), money(d.value)]) }}
      actions={<CornerLink href="/mis" label="Open the MIS" />}>
      <MonthBars key={month} data={data} selected={month} short={moneyShort} full={money} minHeight={150} />
    </ChartCard>
  );
}

function CloseMonth({ month, uncategorized, unreconciled, toPay = 0, toMove = 0, style }: {
  month: string; uncategorized: number; unreconciled: number; toPay?: number; toMove?: number; style?: React.CSSProperties;
}) {
  const clear = uncategorized === 0 && unreconciled === 0 && toMove === 0;
  return (
    <Card className="flex flex-col" label="Before you close the month" style={style}>
      <CardTitle>Before you close {monthLabel(month, "short")}</CardTitle>
      {clear ? (
        <p className="mt-5 text-[21px] font-semibold leading-[1.15] tracking-[-0.025em] text-primary-text">Every transaction is categorised and reconciled.</p>
      ) : (
        <ul className="mt-5 grid gap-1.5 text-[21px] font-semibold leading-[1.15] tracking-[-0.025em] text-primary-text xl:text-[22px]">
          {uncategorized > 0 && <li>{uncategorized} need a category</li>}
          {unreconciled > 0 && <li>{unreconciled} not reconciled</li>}
          {toMove > 0 && <li><Link href="/transactions?view=move" className="underline-offset-4 hover:underline">{toMove} to move to a new category</Link></li>}
        </ul>
      )}
      {toPay > 0 && <Link href="/accounting" className="mt-2 text-[14px] font-medium text-attention underline-offset-4 hover:underline">{toPay} bill{toPay === 1 ? "" : "s"} still to pay</Link>}
      <p className="mb-5 mt-2 text-[14px] text-fg2">Clear these so the month's figures are final.</p>
      <Link href={`/transactions?view=${uncategorized > 0 || clear ? "review" : unreconciled > 0 ? "unmatched" : "move"}&month=${month}`} className="btn-primary mt-auto w-full">
        <ReceiptText className="h-5 w-5" aria-hidden="true" />
        Review transactions
      </Link>
    </Card>
  );
}

function Payments({ payments, className = "", style }: { payments: Payment[]; className?: string; style?: React.CSSProperties }) {
  return (
    <Card className={`flex flex-col ${className}`} label="Upcoming payments" style={style}>
      <div className="flex items-center justify-between gap-3">
        <CardTitle>Upcoming payments</CardTitle>
      </div>
      {payments.length === 0 ? (
        <p className="mt-3 text-[13.5px] text-fg3">No recurring payments set up.</p>
      ) : (
        <ul className="thin-scroll mt-4 grid max-h-[260px] grid-cols-[minmax(0,1fr)] gap-3.5 overflow-y-auto overscroll-contain pr-1">
          {payments.map((p, i) => (
            <motion.li key={p.id} custom={i} variants={rowV} className="flex items-center gap-3.5">
              <span aria-hidden="true" className="grid h-9 w-9 flex-none place-items-center rounded-[10px] bg-attention-tint text-attention">
                <CalendarClock className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium leading-[1.3]">{p.name}</span>
                <span className="block text-xs text-fg3">
                  Due <time dateTime={p.next_due_on}>{dayLabel(p.next_due_on)}</time> · {CADENCE[p.cadence]}
                </span>
              </span>
              {p.amount_minor !== null && (
                <span className="flex-none text-sm font-medium tabular-nums" title={moneyExact(p.amount_minor)}>{money(p.amount_minor)}</span>
              )}
            </motion.li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function CodCard({ tile, style }: { tile: Tile; style?: React.CSSProperties }) {
  return (
    <motion.section variants={cardV} style={style} aria-label="COD awaiting remittance"
      className="swirl flex min-h-[200px] flex-col rounded-[20px] p-5 shadow-card">
      <div className="flex items-start justify-between gap-3">
        <h2 className="section-title">COD awaiting remittance</h2>
        <CornerLink href="/mis" label="Open logistics figures" onDark />
      </div>
      <p className="figure mt-auto pt-3 text-[40px] xl:text-[42px]" title={money(tile.value)}>{moneyShort(tile.value)}</p>
      <p className="mt-2 text-[13px] text-[#b9d4c3]">Cash on delivery collected by couriers and not yet paid out to you.</p>
    </motion.section>
  );
}

/** Semicircle filled to the share of shipments that came back. The share is the metric's own value. */
function RtoGauge({ tile, style, since }: { tile: Tile; style?: React.CSSProperties; since?: string }) {
  const raw = useId();
  const pid = `hatch-${raw.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const share = Math.min(100, Math.max(0, tile.value * 100));
  const D = "M32 120a98 98 0 0 1 196 0";
  return (
    <Card className="flex flex-col" label="Return-to-origin rate" style={style}>
      <div className="flex items-center justify-between gap-3">
        <CardTitle>Return-to-origin rate</CardTitle>
        <CornerLink href="/mis" label="Open logistics figures" />
      </div>
      <div className="relative mx-auto mt-3 grid w-full max-w-[290px] flex-1 place-items-end">
        <svg viewBox="0 0 260 142" className="h-auto w-full overflow-visible" aria-hidden="true">
          <defs>
            <pattern id={pid} patternUnits="userSpaceOnUse" width="8" height="8">
              <rect width="8" height="8" style={{ fill: "var(--card)" }} />
              <path d="M-2 2l4-4M0 8l8-8M6 10l4-4" style={{ stroke: "var(--hatch)", strokeWidth: 2 }} />
            </pattern>
          </defs>
          <path d={D} pathLength={100} fill="none" strokeWidth={36} strokeLinecap="butt" style={{ stroke: `url(#${pid})` }} />
          <motion.path d={D} pathLength={100} fill="none" strokeWidth={36} strokeLinecap="butt" style={{ stroke: "var(--loss)" }}
            initial={{ strokeDasharray: "0 100" }} animate={{ strokeDasharray: `${share} 100` }}
            transition={{ duration: 1.3, ease: E_INOUT, delay: 0.45 }} />
        </svg>
        <p className="absolute inset-x-0 bottom-0 grid justify-items-center">
          <span className="figure text-[44px] xl:text-[48px]">{percent(tile.value)}</span>
          <span className="mt-1 text-[13px] text-fg2">of shipments came back</span>
        </p>
      </div>
      <ul className="mt-5 flex flex-wrap justify-center gap-x-4 gap-y-2 text-[13px] text-fg2">
        <li className="inline-flex items-center gap-2"><span aria-hidden="true" className="h-4 w-4 rounded-full bg-loss" />Returned</li>
        <li className="inline-flex items-center gap-2"><span aria-hidden="true" className="hatch h-4 w-4 rounded-full" />Delivered or in transit</li>
      </ul>
      {tile.previous !== null && <p className="mt-3 text-center text-xs text-fg3">{percent(tile.previous)} {since ? `in ${since}` : "the month before"}</p>}
    </Card>
  );
}

export function DashboardView({ data, month }: { data: DashboardData; month: string }) {
  const { finance, logistics } = data;
  const previous = addMonths(month, -1);
  // This month so far is compared with all of last month: say so, e.g. "Nov 26 (full month)".
  const since = month === currentMonth() ? `${monthLabel(previous, "short")} (full month)` : undefined;
  const area = (a: string) => ({ gridArea: a });
  const cod = logistics?.tiles.find((t) => t.key === "cod_pending");
  const rto = logistics?.tiles.find((t) => t.key === "rto_rate");

  // Founders and accounts: the full board, laid out like the reference design.
  if (finance && logistics && cod && rto) {
    return (
      <div className="dash-grid">
        {finance.tiles.map((t, i) => (
          <StatTile key={t.key} tile={t} previousMonth={previous} compareLabel={since} hero={i === 0} href="/mis" area={`s${i + 1}`} />
        ))}
        <RevenueBars data={finance.revenue} label={finance.revenueLabel} month={month} style={area("an")} />
        <CloseMonth month={month} uncategorized={finance.uncategorized} unreconciled={finance.unreconciled} toPay={finance.toPay} toMove={finance.toMove} style={area("re")} />
        <Payments payments={finance.payments} style={area("pr")} />
        <CodCard tile={cod} style={area("tr")} />
        <RtoGauge tile={rto} style={area("pg")} since={since} />
      </div>
    );
  }

  // Any other mix of permissions: the cards the role can see, in a simple grid.
  return (
    <div className="grid gap-3 sm:gap-4 md:grid-cols-2 xl:grid-cols-3">
      {finance && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 md:col-span-2 xl:col-span-3 xl:grid-cols-4">
            {finance.tiles.map((t, i) => <StatTile key={t.key} tile={t} previousMonth={previous} compareLabel={since} hero={i === 0} href="/mis" />)}
          </div>
          <RevenueBars data={finance.revenue} label={finance.revenueLabel} month={month} />
          <CloseMonth month={month} uncategorized={finance.uncategorized} unreconciled={finance.unreconciled} toPay={finance.toPay} toMove={finance.toMove} />
          <Payments payments={finance.payments} />
        </>
      )}
      {logistics && (
        <>
          {!finance && (
            <div className="grid grid-cols-2 gap-3 sm:gap-4 md:col-span-2 xl:col-span-3 xl:grid-cols-3">
              {logistics.tiles.map((t, i) => <StatTile key={t.key} tile={t} previousMonth={previous} compareLabel={since} hero={i === 0} href="/mis" />)}
            </div>
          )}
          {rto && <RtoGauge tile={rto} since={since} />}
          {cod && finance && <CodCard tile={cod} />}
        </>
      )}
    </div>
  );
}
