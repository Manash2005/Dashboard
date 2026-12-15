// The Analytics filters: which dates, compared with which dates, for which
// sales channel. Read from and written to the address bar.
import { MONTHS_SHOWN, addMonths, currentMonth, lastCompletedMonth, monthEnd, monthLabel, recentMonths, todayIST } from "./format";

export { todayIST };

export const CHANNELS = [
  { id: "all", label: "All channels" },
  { id: "shopify", label: "Shopify" },
  { id: "amazon", label: "Amazon" },
  { id: "b2b", label: "B2B" },
  { id: "offline", label: "Offline events" },
] as const;
export type Channel = (typeof CHANNELS)[number]["id"];

export const COMPARES = [
  { id: "none", label: "No comparison" },
  { id: "prev", label: "Previous period" },
  { id: "yoy", label: "Same period last year" },
] as const;
export type Compare = (typeof COMPARES)[number]["id"];

/** A month ("2026-11"), a preset, or a custom range. */
export type PeriodKey = string;
export const PRESETS = [
  { id: "3m", label: "Last 3 months" },
  { id: "6m", label: "Last 6 months" },
  { id: "12m", label: "Last 12 months" },
  { id: "fytd", label: "Financial year to date" },
  { id: "custom", label: "Custom range…" },
] as const;

export type Range = { from: string; to: string };
export type Filters = { period: PeriodKey; from?: string; to?: string; compare: Compare; channel: Channel };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: string, n: number) => iso(new Date(utc(d).getTime() + n * 86_400_000));
const validDate = (d: string | null | undefined): d is string => !!d && ISO.test(d) && iso(utc(d)) === d;

const MAX_DAYS = 731; // about 24 months

/** Period options for the select: this month so far, the months before it, then the presets. */
export function periodOptions() {
  const now = currentMonth();
  const months = recentMonths(MONTHS_SHOWN).map((m) => ({ id: m.slice(0, 7), label: m === now ? `${monthLabel(m)} (to date)` : monthLabel(m) }));
  return [...months, ...PRESETS];
}

export function parseFilters(params: URLSearchParams): Filters {
  const p = params.get("p") ?? "";
  const compare = (COMPARES.find((c) => c.id === params.get("cmp"))?.id ?? "prev") as Compare;
  const channel = (CHANNELS.find((c) => c.id === params.get("ch"))?.id ?? "all") as Channel;
  if (p === "custom") {
    const from = params.get("from"), to = params.get("to");
    if (validDate(from) && validDate(to) && from <= to && to <= todayIST() && daysBetween(from, to) <= MAX_DAYS) {
      return { period: "custom", from, to, compare, channel };
    }
  }
  const known = periodOptions().some((o) => o.id === p && o.id !== "custom");
  return { period: known ? p : currentMonth().slice(0, 7), compare, channel };
}

export function filtersQuery(f: Filters) {
  const q = new URLSearchParams({ p: f.period });
  if (f.period === "custom" && f.from && f.to) { q.set("from", f.from); q.set("to", f.to); }
  q.set("cmp", f.compare);
  q.set("ch", f.channel);
  return q.toString();
}

export function customRangeProblem(from: string, to: string): string | null {
  if (!validDate(from) || !validDate(to)) return "Pick both dates.";
  if (from > to) return "The start date is after the end date.";
  if (to > todayIST()) return "The end date is in the future.";
  if (daysBetween(from, to) > MAX_DAYS) return "Pick at most 24 months.";
  return null;
}

const daysBetween = (a: string, b: string) => Math.round((utc(b).getTime() - utc(a).getTime()) / 86_400_000);

export function resolveRange(f: Filters): Range {
  const last = lastCompletedMonth();
  switch (f.period) {
    case "3m": return { from: addMonths(last, -2), to: monthEnd(last) };
    case "6m": return { from: addMonths(last, -5), to: monthEnd(last) };
    case "12m": return { from: addMonths(last, -11), to: monthEnd(last) };
    case "fytd": {
      const t = todayIST();
      const y = Number(t.slice(0, 4)) - (Number(t.slice(5, 7)) < 4 ? 1 : 0);
      return { from: `${y}-04-01`, to: t };
    }
    case "custom": return { from: f.from!, to: f.to! };
    default: return { from: `${f.period}-01`, to: monthEnd(`${f.period}-01`) };
  }
}

/** Whole calendar months in the range, or null when it starts or ends mid-month. */
export function wholeMonths(r: Range): number | null {
  if (r.from.slice(8) !== "01" || monthEnd(r.to.slice(0, 8) + "01") !== r.to) return null;
  const [fy, fm] = [Number(r.from.slice(0, 4)), Number(r.from.slice(5, 7))];
  const [ty, tm] = [Number(r.to.slice(0, 4)), Number(r.to.slice(5, 7))];
  return (ty - fy) * 12 + (tm - fm) + 1;
}

/** The same rule as run_metric's :prev_from: whole months shift by months, anything else by days. */
export function comparisonRange(r: Range, c: Compare): Range | null {
  if (c === "none") return null;
  const months = wholeMonths(r);
  if (c === "yoy") {
    if (months) return { from: addMonths(r.from, -12), to: monthEnd(addMonths(r.to.slice(0, 8) + "01", -12)) };
    const back = (d: string) => {
      const x = utc(d);
      x.setUTCFullYear(x.getUTCFullYear() - 1);
      return iso(x);
    };
    return { from: back(r.from), to: back(r.to) };
  }
  if (months) return { from: addMonths(r.from, -months), to: addDays(r.from, -1) };
  const len = daysBetween(r.from, r.to) + 1;
  return { from: addDays(r.from, -len), to: addDays(r.from, -1) };
}

/** The months the trend charts show: the period's own months, or the six to its end for a single month. */
export function trendRange(r: Range): Range {
  if (wholeMonths(r) === 1) return { from: addMonths(r.from, -5), to: r.to };
  return r;
}

const dayMonth = (d: string) => utc(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const monYear = (d: string) => monthLabel(d.slice(0, 8) + "01", "long").replace(/^(\w{3})\w*/, "$1");

/**
 * The comparison period's name. While the period is still under way (this month to date), its
 * comparison is a whole period, so the name says so: "November 2026 (full month)".
 */
export function compareLabel(range: Range, comp: Range): string {
  if (range.to <= todayIST()) return rangeLabel(comp);
  return `${rangeLabel(comp)} (${wholeMonths(comp) === 1 ? "full month" : "full period"})`;
}

export function rangeLabel(r: Range): string {
  const months = wholeMonths(r);
  if (months === 1) return monthLabel(r.from);
  const sameYear = r.from.slice(0, 4) === r.to.slice(0, 4);
  if (months) return sameYear ? `${monYear(r.from).split(" ")[0]} – ${monYear(r.to)}` : `${monYear(r.from)} – ${monYear(r.to)}`;
  return `${dayMonth(r.from)}${sameYear ? "" : ` ${r.from.slice(0, 4)}`} – ${dayMonth(r.to)} ${r.to.slice(0, 4)}`;
}
