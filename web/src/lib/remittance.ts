/**
 * Reads a courier's COD remittance report in the browser: which parcel was paid, when, how much.
 * Only those three values are sent on; the customer details in the file never leave the browser.
 */

export type RemittanceRow = { awb: string; remitted_on: string; amount_minor: number | null };
export type Columns = { awb: number; date: number; amount: number; status: number };   // -1: not in the file
export type Report = { headers: string[]; rows: string[][]; columns: Columns };
export type Preview = {
  parcels: number; matched: number; unknown: number; newly_paid: number; newly_paid_minor: number;
  amount_differs: number; awaiting_before_minor: number; awaiting_after_minor: number; saved: boolean;
};

export const MAX_BYTES = 10 * 1024 * 1024;

// best name first
const NAMES: Record<keyof Columns, string[]> = {
  awb: ["awb", "awb number", "awb no", "awb code", "awb id", "waybill", "waybill number", "tracking number", "tracking id", "tracking no"],
  date: ["remittance date", "cod remittance date", "remitted date", "remitted on", "date of remittance", "remittance on", "payout date",
    "payment date", "paid date", "paid on", "utr date", "settlement date", "settled on", "transfer date", "transaction date"],
  // what the customer paid, before the courier takes its charges off
  amount: ["cod amount", "cod value", "cod collected", "collected amount", "collectable amount", "collectible amount",
    "cod remitted", "remitted amount", "amount remitted"],
  status: ["remittance status", "cod remittance status", "payment status", "payout status", "cod status", "settlement status"],
};
const NOT_PAID = /pending|unpaid|not |due|process|hold|fail|initiated|scheduled/i;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const first = src.slice(0, src.search(/\r?\n|$/));
  const sep = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && (cell === "" || cell === "=")) { quoted = true; cell = ""; }   // ="123" keeps a number as text in Excel
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); out.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  row.push(cell);
  out.push(row);
  return out.map((r) => r.map((c) => c.trim())).filter((r) => r.some(Boolean));
}

function find(headers: string[], key: keyof Columns): number {
  const have = headers.map(norm);
  for (const name of NAMES[key]) {
    const at = have.indexOf(name);
    if (at >= 0) return at;
  }
  return -1;
}

/** The header is the first row that names a tracking number; some reports start with a title. */
export function readReport(text: string): Report {
  const all = parseCsv(text);
  if (all.length < 2) throw new Error("This file has no rows.");
  const at = Math.max(0, all.slice(0, 20).findIndex((r) => find(r, "awb") >= 0));
  const headers = all[at];
  return {
    headers,
    rows: all.slice(at + 1),
    columns: { awb: find(headers, "awb"), date: find(headers, "date"), amount: find(headers, "amount"), status: find(headers, "status") },
  };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SLASHED = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})(?!\d)/;

/** YYYY-MM-DD, or null. Indian reports write the day first; monthFirst is for a file that clearly does not. */
export function parseDay(text: string, monthFirst = false): string | null {
  const s = text.trim();
  let y = 0, m = 0, d = 0;
  let hit = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(s);
  if (hit) [y, m, d] = [+hit[1], +hit[2], +hit[3]];
  else if ((hit = SLASHED.exec(s))) {
    [d, m, y] = monthFirst ? [+hit[2], +hit[1], +hit[3]] : [+hit[1], +hit[2], +hit[3]];
  } else if ((hit = /^(\d{1,2})(?:st|nd|rd|th)?[-/ ]([a-z]{3})[a-z]*[-/, ]+(\d{2}|\d{4})(?!\d)/i.exec(s))) {
    [d, m, y] = [+hit[1], MONTHS.indexOf(hit[2].toLowerCase()) + 1, +hit[3]];
  } else if ((hit = /^([a-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})/i.exec(s))) {
    [d, m, y] = [+hit[2], MONTHS.indexOf(hit[1].toLowerCase()) + 1, +hit[3]];
  }
  if (y > 0 && y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (y < 2015 || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

/** Rupees as written ("₹1,234.50", "Rs. 99") in paise, or null. */
export function parsePaise(text: string): number | null {
  const s = text.replace(/₹|rs\.?|inr|,|\s/gi, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

/** The paid parcels in the report. today: YYYY-MM-DD in India; a later date is a planned payment, not a made one. */
export function paidRows(report: Report, today: string): { rows: RemittanceRow[]; unpaid: number; unreadable: number } {
  const { awb, date, amount, status } = report.columns;
  const slashed = report.rows.map((r) => SLASHED.exec(r[date] ?? "")).filter((h) => h !== null);
  const monthFirst = slashed.some((h) => +h[2] > 12) && !slashed.some((h) => +h[1] > 12);
  const rows: RemittanceRow[] = [];
  let unpaid = 0;
  let unreadable = 0;
  for (const r of report.rows) {
    const id = (r[awb] ?? "").replace(/^'/, "").trim();
    if (!id) continue;   // a total or a blank line
    if (/^\d(\.\d+)?e\+\d+$/i.test(id)) {
      throw new Error("Excel shortened the tracking numbers in this file (like 1.23E+12). Download the report again and upload it without opening it in Excel.");
    }
    const written = (r[date] ?? "").trim();
    const day = parseDay(written, monthFirst);
    if (!day && /\d/.test(written)) { unreadable += 1; continue; }
    if (!day || day > today || (status >= 0 && NOT_PAID.test(r[status] ?? ""))) { unpaid += 1; continue; }
    rows.push({ awb: id, remitted_on: day, amount_minor: amount >= 0 ? parsePaise(r[amount] ?? "") : null });
  }
  return { rows, unpaid, unreadable };
}
