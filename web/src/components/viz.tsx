"use client";

// The chart kit shared by Dashboard and Analytics, in the Forest style:
// pill-ended bars in the forest series color, the selected bar in deep
// forest, comparison periods hatched, values below zero in loss red under a
// zero line. One series color per chart; identity is carried by position and
// labels, never by a second shade of green.
import { LayoutGroup, motion } from "motion/react";
import { Fragment, useId, useState } from "react";
import { monthLabel } from "@/lib/format";
import { cardV, CardTitle, E_OUT, E_P4 } from "./kit";

export type Table = { columns: string[]; rows: string[][] };

/** A card holding one chart, with its numbers one click away as a table. */
export function ChartCard({ title, sub, tag, table, tableView, className = "", style, children, actions }: {
  title: string;
  sub?: string;
  /** Says when the card ignores a filter, e.g. "All channels". */
  tag?: string;
  table?: Table;
  /** A richer table (expandable rows, info buttons) shown by "Show table" instead of `table`. */
  tableView?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const id = useId();
  const [showTable, setShowTable] = useState(false);
  return (
    <motion.section variants={cardV} aria-labelledby={`${id}-h`} style={style} className={`card relative flex flex-col ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <CardTitle id={`${id}-h`}>{title}</CardTitle>
          {(sub || tag) && (
            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[13px] text-fg3">
              {sub}
              {tag && <span className="pill bg-sunken text-fg2">{tag}</span>}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {actions}
          {(table || tableView) && (
            <button className="btn-quiet btn-sm" aria-pressed={showTable} onClick={() => setShowTable(!showTable)}>
              {showTable ? "Show chart" : "Show table"}
            </button>
          )}
        </div>
      </div>
      {showTable && tableView ? tableView : showTable && table ? <DataTable table={table} /> : children}
    </motion.section>
  );
}

export function DataTable({ table }: { table: Table }) {
  // More than three columns do not fit a phone: there each row becomes a small card,
  // its first cell the title and the rest label and value.
  const stack = table.columns.length > 3;
  return (
    <>
    {stack && (
      <ul className="mt-4 grid gap-2.5 sm:hidden">
        {table.rows.map((r, ri) => (
          <li key={ri} className="rounded-xl bg-sunken px-3.5 py-3 text-sm">
            <p className="font-medium">{r[0]}</p>
            <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 tabular-nums">
              {r.slice(1).map((cell, i) => (
                <Fragment key={i}>
                  <dt className="text-fg3">{table.columns[i + 1]}</dt>
                  <dd className="text-right">{cell}</dd>
                </Fragment>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    )}
    {/* relative: screen-reader text inside stays clipped by the scroll box instead of widening the page */}
    <div className={`thin-scroll relative mt-4 overflow-x-auto ${stack ? "hidden sm:block" : ""}`}>
      <table className="w-full text-sm tabular-nums">
        <thead>
          <tr className="text-left text-fg3">
            {table.columns.map((c, i) => <th key={c} className={`py-2 pr-3 font-medium ${i ? "text-right" : ""}`}>{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, ri) => (
            <tr key={ri} className="border-t border-line">
              {r.map((cell, i) => <td key={i} className={`py-2 pr-3 ${i ? "text-right whitespace-nowrap" : ""}`}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

export type MonthDatum = { month: string; value: number; compare?: number | null };

/**
 * Monthly bars. The selected month is deep forest, the rest forest; a hatched
 * bar beside each month is the comparison period. Values below zero hang from
 * a zero line in loss red, so a loss never reads as a small profit.
 */
export function MonthBars({ data, selected, short, full, compareName, minHeight = 190 }: {
  data: MonthDatum[];
  selected?: string;
  short: (v: number) => string;
  full: (v: number) => string;
  /** Names the comparison month for month i, e.g. "Nov 2025". */
  compareName?: (i: number) => string;
  minHeight?: number;
}) {
  const id = useId();
  const [sel, setSel] = useState(() => {
    const i = data.findIndex((d) => d.month === selected);
    return i >= 0 ? i : data.length - 1;
  });
  const values = data.flatMap((d) => [d.value, d.compare ?? 0]);
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const zero = (max / span) * 100; // % from the top
  const hasCompare = data.some((d) => d.compare !== undefined && d.compare !== null);
  const dense = data.length > 12;
  const cur = data[sel];

  const bar = (v: number, kind: "now" | "then", on: boolean, i: number) => {
    if (v === 0) return <span className="absolute inset-x-0 h-[3px] rounded-full bg-[var(--chart-grid)]" style={{ top: `calc(${zero}% - 1.5px)` }} />;
    const h = (Math.abs(v) / span) * 100;
    const pos = v > 0 ? { bottom: `${100 - zero}%`, height: `${h}%` } : { top: `${zero}%`, height: `${h}%` };
    const tone = kind === "then"
      ? "hatch"
      : v < 0
        ? `bg-loss ${on ? "" : "opacity-75"}`
        : on ? "bg-primary-strong dark:bg-[var(--forest-400)]" : "bg-[var(--chart-1)] opacity-80";
    return (
      <span className="absolute inset-x-0 min-h-1.5 overflow-hidden rounded-full" style={pos}>
        <motion.span initial={{ scaleY: 0 }} animate={{ scaleY: 1 }}
          transition={{ duration: 0.9, ease: E_P4, delay: 0.25 + i * 0.05 }}
          style={{ originY: v > 0 ? 1 : 0 }}
          className={`absolute inset-0 rounded-[inherit] transition-colors duration-300 ${tone}`} />
      </span>
    );
  };

  return (
    <LayoutGroup id={id}>
      <div className="relative mt-11 flex flex-1 flex-col">
        <ol className={`relative grid flex-1 gap-1.5 sm:gap-2.5`} style={{ minHeight, gridTemplateColumns: `repeat(${data.length}, minmax(0, 1fr))` }}>
          {min < 0 && (
            <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 border-t border-dashed border-line-strong"
              style={{ top: `${zero}%` }} />
          )}
          {data.map((d, i) => {
            const on = i === sel;
            const label = `${monthLabel(d.month)}: ${full(d.value)}${d.compare != null && compareName ? `, ${compareName(i)}: ${full(d.compare)}` : ""}`;
            return (
              <li key={d.month} className="relative min-w-0">
                <button type="button" aria-label={label} aria-pressed={on}
                  onPointerEnter={() => setSel(i)} onFocus={() => setSel(i)} onClick={() => setSel(i)}
                  className={`absolute inset-0 mx-auto flex max-w-16 cursor-pointer justify-center gap-[3px] ${hasCompare ? "" : "px-0.5"}`}>
                  <span className="relative h-full flex-1">{bar(d.value, "now", on, i)}</span>
                  {hasCompare && <span className="relative h-full flex-1">{bar(d.compare ?? 0, "then", on, i)}</span>}
                </button>
                {on && (
                  <motion.span layoutId="tip" aria-hidden="true" transition={{ duration: 0.45, ease: E_OUT }}
                    className="pointer-events-none absolute inset-x-0 z-[2] mx-auto w-max whitespace-nowrap rounded-[7px] bg-surface px-2 py-[3px] text-[12px] font-semibold shadow-[0_0_0_1px_var(--border),0_6px_16px_-8px_rgb(19_26_21/0.35)]"
                    style={{ bottom: `calc(${100 - Math.min(zero, zero - (Math.max(0, d.value, d.compare ?? 0) / span) * 100)}% + 8px)` }}>
                    {short(d.value)}
                  </motion.span>
                )}
              </li>
            );
          })}
        </ol>
        <ol aria-hidden="true" className="mt-2.5 grid gap-1.5 sm:gap-2.5" style={{ gridTemplateColumns: `repeat(${data.length}, minmax(0, 1fr))` }}>
          {data.map((d, i) => (
            <li key={d.month} className={`truncate text-center text-[13px] ${i === sel ? "font-semibold text-fg1" : "text-fg3"}`}>
              {dense && i % 2 && i !== sel ? "" : monthLabel(d.month, "short").split(" ")[0]}
            </li>
          ))}
        </ol>
        {cur && (
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-fg2" aria-hidden="true">
            <span><span className="font-semibold text-fg1">{monthLabel(cur.month)}</span> {full(cur.value)}</span>
            {cur.compare != null && compareName && (
              <span className="inline-flex items-center gap-1.5">
                <span className="hatch inline-block h-3 w-3 rounded-full" />
                {compareName(sel)} {full(cur.compare)}
              </span>
            )}
          </p>
        )}
      </div>
    </LayoutGroup>
  );
}

export type HBar = { id: string; label: string; value: number; compare?: number | null; note?: React.ReactNode };

/**
 * Ranked horizontal bars with the value on the right. A hatched bar under each
 * is the comparison period. One color: the label names the row.
 */
export function HBars({ rows, format, compareName, higherIsBetter = true, tone = "forest" }: {
  rows: HBar[];
  format: (v: number) => string;
  compareName?: string;
  higherIsBetter?: boolean;
  tone?: "forest" | "loss";
}) {
  // Bars are sized by amount; a value below zero (a loss) is drawn in loss red, never as an empty bar.
  const max = Math.max(1, ...rows.flatMap((r) => [Math.abs(r.value), Math.abs(r.compare ?? 0)]));
  const w = (v: number) => `${(Math.abs(v) / max) * 100}%`;
  return (
    <ul className="mt-4 grid gap-3.5">
      {rows.map((r, i) => (
        <li key={r.id} className="grid gap-1.5">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 font-medium break-words sm:truncate">{r.label}</span>
            <span className="flex flex-none items-baseline gap-2 tabular-nums">
              {r.compare != null && <Delta now={r.value} then={r.compare} higherIsBetter={higherIsBetter} />}
              <span className={`font-semibold ${r.value < 0 ? "text-loss" : ""}`}>{format(r.value)}</span>
            </span>
          </div>
          <div className="grid gap-1">
            <span className="relative h-2.5 overflow-hidden rounded-full bg-sunken">
              <motion.span initial={{ width: 0 }} animate={{ width: w(r.value) }}
                transition={{ duration: 0.9, ease: E_P4, delay: 0.2 + i * 0.04 }}
                className={`absolute inset-y-0 left-0 rounded-full ${tone === "loss" || r.value < 0 ? "bg-loss" : "bg-[var(--chart-1)]"}`} />
            </span>
            {r.compare != null && (
              <span className="relative h-1.5" title={compareName ? `${compareName}: ${format(r.compare)}` : undefined}>
                <span className="hatch absolute inset-y-0 left-0 rounded-full" style={{ width: w(r.compare) }} />
              </span>
            )}
          </div>
          {r.note && <div className="text-xs text-fg3">{r.note}</div>}
        </li>
      ))}
    </ul>
  );
}

/** Change from the comparison, as ▲/▼ and a percentage, colored by whether it is good. */
export function Delta({ now, then, higherIsBetter = true, points }: {
  now: number;
  then: number;
  higherIsBetter?: boolean;
  /** For ratios: show the change in percentage points. */
  points?: boolean;
}) {
  if (now === then) return <span className="text-xs text-fg3">no change</span>;
  const up = now > then;
  const good = up === higherIsBetter;
  let text: string;
  if (points) text = `${Math.abs((now - then) * 100).toFixed(1)} pts`;
  else if (then === 0) text = "new";
  else text = `${Math.abs(((now - then) / Math.abs(then)) * 100).toFixed(Math.abs((now - then) / then) < 0.1 ? 1 : 0)}%`;
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs font-semibold ${good ? "text-gain" : "text-loss"}`}>
      <span aria-hidden="true">{up ? "▲" : "▼"}</span>
      <span className="sr-only">{up ? "up" : "down"}</span>
      {text}
    </span>
  );
}
