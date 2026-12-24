"use client";

import { motion } from "motion/react";
import { channelLabel } from "@/lib/accounts";
import { Funnel, Pencil, Trash2 } from "lucide-react";
import { dayLabel, moneyExact } from "@/lib/format";
import { methodLabel } from "@/lib/ledger";
import { cardV } from "./kit";

export type TransactionRow = {
  id: string;
  occurred_on: string;
  amount_minor: number;
  direction: "in" | "out";
  description: string | null;
  notes: string | null;
  external_ref: string | null;
  created_via: "import" | "connector" | "manual" | "assistant";
  category_id: string | null;
  category_status: "uncategorized" | "suggested" | "rule" | "confirmed";
  reconciliation_status: "unmatched" | "matched" | "ignored";
  categories: { name: string } | null;
  vendors: { name: string } | null;
  payment_method_id: string | null;
  payment_methods: { name: string; masked_ref: string | null } | null;
  channel: string;
  event_name: string | null;
  payment_status: "paid" | "to_pay";
  paid_on: string | null;
  suggested_category_id: string | null;
  /** True on the money-out line of a stock purchase (attributes.stock_purchase). */
  stock_purchase: boolean | null;
};
export const TRANSACTION_COLUMNS =
  "id, occurred_on, amount_minor, direction, description, notes, external_ref, created_via, category_id, category_status, reconciliation_status, categories(name), vendors(name), payment_method_id, payment_methods(name, masked_ref), channel, event_name, payment_status, paid_on, suggested_category_id, stock_purchase:attributes->stock_purchase";

const RECON = {
  matched: ["Matched", "bg-gain-tint text-gain"],
  unmatched: ["Unmatched", "bg-attention-tint text-attention"],
  ignored: ["Ignored", "bg-sunken text-fg2"],
} as const;
// A cost entered by hand has no bank line to match, by design.
const MANUAL_RECON = ["No bank line", "bg-sunken text-fg2"] as const;

/** What the Reconciliation column can show, and so what it can be filtered by. */
export const RECON_FILTERS = [
  { id: "matched", label: RECON.matched[0] },
  { id: "unmatched", label: RECON.unmatched[0] },
  { id: "ignored", label: RECON.ignored[0] },
  { id: "manual", label: MANUAL_RECON[0] },
] as const;
export type ReconFilter = "all" | (typeof RECON_FILTERS)[number]["id"];

/**
 * A spreadsheet-style filter button for a column heading: a funnel over a native list, so it opens
 * outside the scrolling table and works by keyboard. It is highlighted only while a choice other
 * than All is in force; the choice itself shows when the list is open.
 */
export function ColumnFilter({ label, value, onChange, children, showLabel = false }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
  /** Writes the column name beside the funnel, for phones, where the column headings are hidden. */
  showLabel?: boolean;
}) {
  const active = value !== "all";
  return (
    <span className={`relative inline-flex flex-none items-center gap-1.5 rounded-full transition-colors duration-200 has-[:focus-visible]:shadow-[0_0_0_3px_var(--ring)]
      ${showLabel ? "h-9 px-3.5 text-sm font-medium shadow-card" : "h-7 w-7 justify-center"}
      ${active ? "bg-primary text-primary-fg" : `${showLabel ? "bg-surface text-fg2" : "text-fg3"} hover:bg-sunken hover:text-fg1`}`}>
      <Funnel className="h-3.5 w-3.5" aria-hidden="true" fill={active ? "currentColor" : "none"} />
      {showLabel && label}
      <select aria-label={`Filter by ${label.toLowerCase()}${active ? " (filtered)" : ""}`} value={value}
        onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0">
        <option value="all">All</option>
        {children}
      </select>
    </span>
  );
}

const iconBtn =
  "grid h-9 w-9 cursor-pointer place-items-center rounded-full text-fg2 transition-colors duration-200 hover:bg-sunken hover:text-fg1";

export function TransactionsTable({ rows, onEdit, onDelete, dim, filters, empty }: {
  rows: TransactionRow[];
  onEdit?: (row: TransactionRow) => void;
  onDelete?: (row: TransactionRow) => void;
  dim?: boolean;
  /** Filter buttons for the Bank, Category and Reconciliation headings. */
  filters?: { bank?: React.ReactNode; category?: React.ReactNode; reconciliation?: React.ReactNode };
  /** Shown in place of rows when there are none; the headings, and so the filters, stay. */
  empty?: React.ReactNode;
}) {
  const actions = !!(onEdit && onDelete);
  return (
    <motion.div variants={cardV}
      className={`thin-scroll relative overflow-x-auto rounded-[20px] bg-surface shadow-card transition-opacity duration-300 ${dim ? "opacity-60" : ""}`}>
      <table className="w-full text-sm md:min-w-[800px]">
        <thead>
          <tr className="text-left text-fg3">
            <th className="hidden px-4 py-3.5 font-medium md:table-cell">Date</th>
            {/* The account the money went out of or came into. On phones it folds into the description cell. */}
            <th className="hidden px-4 py-3.5 font-medium md:table-cell">
              {filters?.bank ? <span className="-my-1 inline-flex items-center gap-1">Bank{filters.bank}</span> : "Bank"}
            </th>
            <th className="px-4 py-3.5 font-medium">Description</th>
            {/* On phones these fold into the description cell, so the amount is never off-screen. */}
            {(["Category", "Vendor", "Reconciliation"] as const).map((h) => {
              const filter = h === "Category" ? filters?.category : h === "Reconciliation" ? filters?.reconciliation : null;
              return (
                <th key={h} className="hidden px-4 py-3.5 font-medium md:table-cell">
                  {filter ? <span className="-my-1 inline-flex items-center gap-1">{h}{filter}</span> : h}
                </th>
              );
            })}
            <th className="hidden px-4 py-3.5 text-right font-medium md:table-cell">Amount</th>
            {actions && <th className="sticky right-0 bg-surface px-3 py-3.5"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr className="border-t border-line">
              <td colSpan={8} className="px-4 py-8 text-center text-fg2">{empty ?? "No transactions."}</td>
            </tr>
          )}
          {rows.map((r) => {
            const [label, tone] = r.created_via === "manual" && r.reconciliation_status === "ignored"
              ? MANUAL_RECON : RECON[r.reconciliation_status];
            const categorised = r.category_status === "rule" || r.category_status === "confirmed";
            const name = r.description ?? "transaction";
            const amount = `${r.direction === "in" ? "+" : "-"}${moneyExact(r.amount_minor)}`;
            const bank = r.payment_methods ? methodLabel(r.payment_methods) : null;
            return (
              <tr key={r.id} className="group border-t border-line">
                <td className="hidden px-4 py-3 whitespace-nowrap tabular-nums md:table-cell">{dayLabel(r.occurred_on)}</td>
                <td className="hidden px-4 py-3 text-fg2 md:table-cell">
                  <span className="block max-w-[12rem] truncate whitespace-nowrap" title={bank ?? undefined}>{bank ?? "—"}</span>
                </td>
                <td className="px-4 py-3">
                  <div className="mb-0.5 text-xs text-fg3 tabular-nums md:hidden">{dayLabel(r.occurred_on)}</div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>{r.description ?? "No description"}</span>
                    {r.created_via === "manual" && <span className="pill bg-primary-tint text-primary-text">Added in app</span>}
                    {r.payment_status === "to_pay" && <span className="pill bg-attention-tint text-attention">To pay</span>}
                    {r.channel && r.channel !== "common" && <span className="pill bg-sunken text-fg2">{channelLabel(r.channel)}</span>}
                    {r.event_name && <span className="pill bg-sunken text-fg2">{r.event_name}</span>}
                  </div>
                  {r.external_ref && <div className="font-mono text-xs text-fg3">{r.external_ref}</div>}
                  {r.notes && <div className="mt-0.5 max-w-[26rem] truncate text-xs text-fg3" title={r.notes}>{r.notes}</div>}
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs text-fg2 md:hidden">
                    <span className={`text-sm font-semibold tabular-nums ${r.direction === "in" ? "text-gain" : "text-fg1"}`}>{amount}</span>
                    {categorised && r.categories?.name}
                    {r.category_status === "uncategorized" && <span className="text-attention">Needs category</span>}
                    {r.category_status === "suggested" && <span className="text-info">Suggestion to review</span>}
                    {bank && <span>· {bank}</span>}
                  </div>
                </td>
                <td className="hidden px-4 py-3 md:table-cell">
                  {r.category_status === "uncategorized" && <span className="pill bg-attention-tint text-attention">Needs category</span>}
                  {r.category_status === "suggested" && <span className="pill bg-info-tint text-info">Suggestion to review</span>}
                  {categorised && r.categories?.name}
                  {r.suggested_category_id && <span className="mt-1 block"><span className="pill bg-info-tint text-info">New category to confirm</span></span>}
                </td>
                <td className="hidden px-4 py-3 text-fg2 md:table-cell">{r.vendors?.name ?? "—"}</td>
                <td className="hidden px-4 py-3 md:table-cell"><span className={`pill ${tone}`}>{label}</span></td>
                <td className={`hidden px-4 py-3 text-right whitespace-nowrap tabular-nums md:table-cell ${r.direction === "in" ? "text-gain" : ""}`}>
                  {amount}
                </td>
                {actions && (
                  <td className="sticky right-0 bg-surface px-2 py-1.5">
                    <span className="flex justify-end gap-0.5">
                      <button type="button" className={iconBtn} aria-label={`Edit ${name}`} title="Edit" onClick={() => onEdit!(r)}>
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button type="button" className={`${iconBtn} hover:bg-loss-tint hover:text-loss`} aria-label={`Delete ${name}`}
                        title="Delete" onClick={() => onDelete!(r)}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </span>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </motion.div>
  );
}
