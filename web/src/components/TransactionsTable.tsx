"use client";

import { motion } from "motion/react";
import { Pencil, Trash2 } from "lucide-react";
import { dayLabel, moneyExact } from "@/lib/format";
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
};
export const TRANSACTION_COLUMNS =
  "id, occurred_on, amount_minor, direction, description, notes, external_ref, created_via, category_id, category_status, reconciliation_status, categories(name), vendors(name)";

const RECON = {
  matched: ["Matched", "bg-gain-tint text-gain"],
  unmatched: ["Unmatched", "bg-attention-tint text-attention"],
  ignored: ["Ignored", "bg-sunken text-fg2"],
} as const;
// A cost entered by hand has no bank line to match, by design.
const MANUAL_RECON = ["No bank line", "bg-sunken text-fg2"] as const;

const iconBtn =
  "grid h-9 w-9 cursor-pointer place-items-center rounded-full text-fg2 transition-colors duration-200 hover:bg-sunken hover:text-fg1";

export function TransactionsTable({ rows, onEdit, onDelete, dim }: {
  rows: TransactionRow[];
  onEdit?: (row: TransactionRow) => void;
  onDelete?: (row: TransactionRow) => void;
  dim?: boolean;
}) {
  const actions = !!(onEdit && onDelete);
  return (
    <motion.div variants={cardV}
      className={`thin-scroll overflow-x-auto rounded-[20px] bg-surface shadow-card transition-opacity duration-300 ${dim ? "opacity-60" : ""}`}>
      <table className="w-full min-w-[760px] text-sm">
        <thead>
          <tr className="text-left text-fg3">
            {["Date", "Description", "Category", "Vendor", "Reconciliation"].map((h) => (
              <th key={h} className="px-5 py-3.5 font-medium">{h}</th>
            ))}
            <th className="px-5 py-3.5 text-right font-medium">Amount</th>
            {actions && <th className="sticky right-0 bg-surface px-3 py-3.5"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const [label, tone] = r.created_via === "manual" && r.reconciliation_status === "ignored"
              ? MANUAL_RECON : RECON[r.reconciliation_status];
            const categorised = r.category_status === "rule" || r.category_status === "confirmed";
            const name = r.description ?? "transaction";
            return (
              <tr key={r.id} className="group border-t border-line">
                <td className="px-5 py-3 whitespace-nowrap tabular-nums">{dayLabel(r.occurred_on)}</td>
                <td className="px-5 py-3">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>{r.description ?? "No description"}</span>
                    {r.created_via === "manual" && <span className="pill bg-primary-tint text-primary-text">Added in app</span>}
                  </div>
                  {r.external_ref && <div className="font-mono text-xs text-fg3">{r.external_ref}</div>}
                  {r.notes && <div className="mt-0.5 max-w-[26rem] truncate text-xs text-fg3" title={r.notes}>{r.notes}</div>}
                </td>
                <td className="px-5 py-3">
                  {r.category_status === "uncategorized" && <span className="pill bg-attention-tint text-attention">Needs category</span>}
                  {r.category_status === "suggested" && <span className="pill bg-info-tint text-info">Suggestion to review</span>}
                  {categorised && r.categories?.name}
                </td>
                <td className="px-5 py-3 text-fg2">{r.vendors?.name ?? "—"}</td>
                <td className="px-5 py-3"><span className={`pill ${tone}`}>{label}</span></td>
                <td className={`px-5 py-3 text-right whitespace-nowrap tabular-nums ${r.direction === "in" ? "text-gain" : ""}`}>
                  {r.direction === "in" ? "+" : "-"}{moneyExact(r.amount_minor)}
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
