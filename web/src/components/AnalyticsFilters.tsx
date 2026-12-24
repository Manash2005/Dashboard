"use client";

// The Analytics filters in one row: period (a month, a preset or a custom
// range), what to compare it with, and the sales channel.
import { useState } from "react";
import {
  CHANNELS, COMPARES, customRangeProblem, periodOptions, resolveRange, todayIST,
  type Channel, type Compare, type Filters,
} from "@/lib/period";

// On phones each filter takes the full width, one under the other, so no label is cut off.
const pillSelect = "field w-full min-w-0 cursor-pointer rounded-full bg-surface pr-9 shadow-card sm:w-auto";

/** compare={false} hides the comparison select, for pages that show one period only. */
export function AnalyticsFilters({ value, onChange, compare = true }: { value: Filters; onChange: (f: Filters) => void; compare?: boolean }) {
  const [customOpen, setCustomOpen] = useState(value.period === "custom");
  const current = resolveRange(value);
  const [from, setFrom] = useState(value.from ?? current.from);
  const [to, setTo] = useState(value.to ?? current.to);
  const [problem, setProblem] = useState<string | null>(null);
  const options = periodOptions();
  const shown = customOpen ? "custom" : value.period;

  const pickPeriod = (p: string) => {
    if (p === "custom") {
      setCustomOpen(true);
      setFrom(current.from);
      setTo(current.to > todayIST() ? todayIST() : current.to);
      return;
    }
    setCustomOpen(false);
    setProblem(null);
    onChange({ ...value, period: p, from: undefined, to: undefined });
  };
  const apply = (e: React.FormEvent) => {
    e.preventDefault();
    const p = customRangeProblem(from, to);
    setProblem(p);
    if (!p) onChange({ ...value, period: "custom", from, to });
  };

  return (
    <div role="group" aria-label="Filters" className="grid w-full grid-cols-1 items-center gap-2.5 sm:flex sm:w-auto sm:flex-wrap">
      <select aria-label="Period" className={pillSelect} value={shown} onChange={(e) => pickPeriod(e.target.value)}>
        <optgroup label="Month">
          {options.filter((o) => /^\d{4}-\d{2}$/.test(o.id)).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </optgroup>
        <optgroup label="Range">
          {options.filter((o) => !/^\d{4}-\d{2}$/.test(o.id)).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </optgroup>
      </select>
      {customOpen && (
        <form onSubmit={apply} noValidate aria-label="Custom range"
          className="flex flex-wrap items-center gap-1.5 rounded-full bg-surface py-1 pl-3 pr-1 shadow-card">
          <input type="date" aria-label="From" className="h-9 rounded-full bg-transparent px-1 text-sm outline-none" value={from} max={todayIST()}
            onChange={(e) => setFrom(e.target.value)} />
          <span className="text-fg3" aria-hidden="true">–</span>
          <input type="date" aria-label="To" className="h-9 rounded-full bg-transparent px-1 text-sm outline-none" value={to} max={todayIST()}
            onChange={(e) => setTo(e.target.value)} />
          <button type="submit" className="btn-primary btn-sm">Apply</button>
        </form>
      )}
      {compare && (
        <select aria-label="Compare with" className={pillSelect} value={value.compare}
          onChange={(e) => onChange({ ...value, compare: e.target.value as Compare })}>
          {COMPARES.map((c) => <option key={c.id} value={c.id}>{c.id === "none" ? c.label : `vs ${c.label.toLowerCase()}`}</option>)}
        </select>
      )}
      <select aria-label="Sales channel" className={pillSelect} value={value.channel}
        onChange={(e) => onChange({ ...value, channel: e.target.value as Channel })}>
        {CHANNELS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
      </select>
      {problem && <p role="alert" className="w-full text-sm text-loss">{problem}</p>}
    </div>
  );
}
