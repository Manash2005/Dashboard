// Money arrives as integer minor units (paise). Format only; never total here.
const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const exact = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 });

export const money = (minor: number) => rupees.format(minor / 100);
export const moneyExact = (minor: number) => exact.format(minor / 100);

/** Tile and axis form: ₹6.43 L, ₹1.20 Cr. */
export function moneyShort(minor: number): string {
  const r = Math.abs(minor / 100);
  const sign = minor < 0 ? "-" : "";
  if (r >= 1e7) return `${sign}₹${(r / 1e7).toFixed(2)} Cr`;
  if (r >= 1e5) return `${sign}₹${(r / 1e5).toFixed(2)} L`;
  return money(minor);
}

export const percent = (ratio: number) => `${(ratio * 100).toFixed(1)}%`;

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

export const dayLabel = (date: string) =>
  utc(date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
export const monthLabel = (date: string, style: "long" | "short" = "long") =>
  utc(date).toLocaleDateString("en-IN", { month: style, year: style === "long" ? "numeric" : "2-digit", timeZone: "UTC" });

/** First day of the month `offset` months from `monthStart`. */
export function addMonths(monthStart: string, offset: number): string {
  const d = utc(monthStart);
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1)));
}
export function monthEnd(monthStart: string): string {
  const d = utc(monthStart);
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
}
/** Today in India ("2026-12-15"): the calendar the ledger, the P&L and the date pickers use. */
export const todayIST = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** The month under way in India: where an expense entered today lands. Pages open on it. */
export const currentMonth = (today = todayIST()) => `${today.slice(0, 7)}-01`;

/** The last completed month, for "last 3/6/12 months" which count whole months only. */
export const lastCompletedMonth = (today = todayIST()) => addMonths(currentMonth(today), -1);

/** This month first, then the ones before it. */
export function recentMonths(count = 12, today = todayIST()): string[] {
  const current = currentMonth(today);
  return Array.from({ length: count }, (_, i) => addMonths(current, -i));
}

/** How far back the month pickers go (this month and the 23 before it, about two financial years). */
export const MONTHS_SHOWN = 24;
/** The earliest date an expense can be entered for: the first day of the oldest month the pickers show. */
export const earliestEntryDate = () => recentMonths(MONTHS_SHOWN).at(-1)!;
