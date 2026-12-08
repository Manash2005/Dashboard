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
/** The month most likely being closed: the last completed one. */
export function lastCompletedMonth(today = new Date()): string {
  return iso(new Date(Date.UTC(today.getFullYear(), today.getMonth() - 1, 1)));
}
export function recentMonths(count = 12, today = new Date()): string[] {
  const current = iso(new Date(Date.UTC(today.getFullYear(), today.getMonth(), 1)));
  return Array.from({ length: count }, (_, i) => addMonths(current, -i));
}
