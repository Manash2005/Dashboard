"use client";

import { Lock } from "lucide-react";
import { useRef, useState } from "react";
import { dayLabel, earliestEntryDate, moneyExact } from "@/lib/format";
import {
  EXPENSE_TYPES, addExpense, addSubCategory, categoryGroups, deleteTransaction, parseRupees, rupeesText,
  todayIST, updateTransaction, type Category, type ExpenseType, type LedgerRefs,
} from "@/lib/ledger";
import { Field, Sheet } from "./Sheet";
import type { TransactionRow } from "./TransactionsTable";

const NEW = "__new";

function CategoryOptions({ groups }: { groups: ReturnType<typeof categoryGroups> }) {
  return (
    <>
      {groups.map(({ root, items }) => (
        <optgroup key={root.id} label={root.name}>
          <option value={root.id}>{items.length ? `${root.name} (general)` : root.name}</option>
          {items.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </optgroup>
      ))}
    </>
  );
}

function VendorInput({ refs, value, onChange, id }: { refs: LedgerRefs; value: string; onChange: (v: string) => void; id: string }) {
  return (
    <>
      <input className="field" list={id} value={value} onChange={(e) => onChange(e.target.value)}
        placeholder="Who was paid" autoComplete="off" maxLength={120} />
      <datalist id={id}>{refs.vendors.map((v) => <option key={v.id} value={v.name} />)}</datalist>
    </>
  );
}

/**
 * Lets a save run once at a time. The busy flag disables the button only after the next render,
 * so a quick double click would otherwise send the same expense twice.
 */
function useLock() {
  const held = useRef(false);
  return {
    take: () => (held.current ? false : (held.current = true)),
    release: () => { held.current = false; },
  };
}

/** What is wrong with an amount parseRupees refused. */
function amountProblem(text: string): string {
  if (/\.\d{3,}\s*$/.test(text.trim())) return "Use at most two digits after the decimal point (paise).";
  if (/^\s*-/.test(text)) return "Enter the amount without a minus sign: an expense is always money out.";
  return "Enter the amount in rupees, for example 1250 or 1,250.50.";
}

/** Null when the date can be used, else what to fix. Same rule for adding and editing. */
function dateProblem(date: string): string | null {
  if (!date) return "Pick the date the money was spent.";
  if (date > todayIST()) return "Pick the date the money was spent (today or earlier).";
  if (date < earliestEntryDate()) return `Pick a date from ${dayLabel(earliestEntryDate())} onwards.`;
  return null;
}

function Problem({ text }: { text: string | null }) {
  return text ? <p role="alert" className="rounded-xl bg-loss-tint px-3.5 py-2.5 text-sm text-loss">{text}</p> : null;
}

// ------------------------------------------------------------------ add expense
export function ExpenseDialog({ open, onClose, onSaved, workspaceId, userId, refs }: {
  open: boolean;
  onClose: () => void;
  onSaved: (occurredOn: string) => void;
  workspaceId: string;
  userId: string;
  refs: LedgerRefs;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Add expense"
      sub="For costs that no connector brings in: travel, influencers, commissions and other variable costs.">
      <ExpenseForm onClose={onClose} onSaved={onSaved} workspaceId={workspaceId} userId={userId} refs={refs} />
    </Sheet>
  );
}

function ExpenseForm({ onClose, onSaved, workspaceId, userId, refs }: {
  onClose: () => void;
  onSaved: (occurredOn: string) => void;
  workspaceId: string;
  userId: string;
  refs: LedgerRefs;
}) {
  const [type, setType] = useState<ExpenseType>("travel");
  const [date, setDate] = useState(todayIST());
  const [amount, setAmount] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [newCategory, setNewCategory] = useState("");
  const [vendor, setVendor] = useState("");
  const [methodId, setMethodId] = useState("");
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lock = useLock();

  const spec = EXPENSE_TYPES.find((t) => t.id === type)!;
  const groups = categoryGroups(refs.categories, spec.roots);
  const singleRoot: Category | undefined = groups.length === 1 ? groups[0].root : undefined;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountMinor = parseRupees(amount);
    if (!amountMinor) return setProblem(amountProblem(amount));
    const badDate = dateProblem(date);
    if (badDate) return setProblem(badDate);
    if (!categoryId) return setProblem("Choose a category.");
    if (categoryId === NEW && !newCategory.trim()) return setProblem("Name the new category.");
    if (!description.trim()) return setProblem("Say what the expense was for.");
    if (!lock.take()) return;
    setBusy(true);
    setProblem(null);
    try {
      const catId = categoryId === NEW ? (await addSubCategory(workspaceId, refs, singleRoot!, newCategory)).id : categoryId;
      await addExpense(workspaceId, userId, refs, {
        occurredOn: date, amountMinor, categoryId: catId, vendor, paymentMethodId: methodId, description, notes,
      });
      onSaved(date);
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
      lock.release();
    }
  };

  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <fieldset className="grid gap-1.5 text-sm">
        <legend className="mb-1.5 font-medium text-fg2">Type</legend>
        <div className="grid grid-cols-2 gap-2">
          {EXPENSE_TYPES.map((t) => (
            <label key={t.id}
              className="flex min-h-11 cursor-pointer items-center rounded-xl bg-sunken px-3.5 py-2 font-medium text-fg2 transition-colors hover:text-fg1 has-[:checked]:bg-primary-tint has-[:checked]:text-primary-text has-[:checked]:shadow-[inset_0_0_0_1.5px_var(--primary)] has-[:focus-visible]:shadow-[0_0_0_3px_var(--ring)]">
              <input type="radio" name="expense-type" value={t.id} checked={type === t.id} className="sr-only"
                onChange={() => { setType(t.id); setCategoryId(""); setNewCategory(""); }} />
              {t.label}
            </label>
          ))}
        </div>
        <span className="text-xs text-fg3">{spec.hint}</span>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Date">
          <input className="field" type="date" value={date} min={earliestEntryDate()} max={todayIST()} onChange={(e) => setDate(e.target.value)} required />
        </Field>
        <Field label="Amount (₹)">
          <input className="field tabular-nums" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00" required autoComplete="off" />
        </Field>
      </div>

      <Field label="Category">
        <select className="field cursor-pointer" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required>
          <option value="" disabled>Choose…</option>
          <CategoryOptions groups={groups} />
          {singleRoot && <option value={NEW}>+ New category…</option>}
        </select>
      </Field>
      {categoryId === NEW && singleRoot && (
        <Field label={`New category under ${singleRoot.name}`} hint="It becomes a choice for the next expense too.">
          <input className="field" value={newCategory} onChange={(e) => setNewCategory(e.target.value)} maxLength={60}
            placeholder={type === "commission" ? "e.g. Distributor commission" : "e.g. Warehouse loading"} autoFocus />
        </Field>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Paid to">
          <VendorInput refs={refs} value={vendor} onChange={setVendor} id="expense-vendors" />
        </Field>
        <Field label="Paid with">
          <select className="field cursor-pointer" value={methodId} onChange={(e) => setMethodId(e.target.value)}>
            <option value="">Not recorded</option>
            {refs.methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </Field>
      </div>

      <Field label="What was it for">
        <input className="field" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200}
          placeholder="e.g. Flights to Mumbai trade show" required />
      </Field>
      <Field label="Notes (optional)">
        <textarea className="field h-auto min-h-20 py-2.5" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
      </Field>

      <p className="rounded-xl bg-attention-tint px-3.5 py-2.5 text-sm text-attention">
        If this payment also shows up as a line in an imported bank statement, categorize that line instead.
        Adding it here as well would count it twice.
      </p>
      <Problem text={problem} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-quiet" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Adding…" : "Add expense"}</button>
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ edit
const SOURCE: Record<string, string> = { import: "a bank import", connector: "a connector", assistant: "the assistant", manual: "the app" };

export function EditDialog({ row, onClose, onSaved, onDelete, workspaceId, refs }: {
  row: TransactionRow | null;
  onClose: () => void;
  onSaved: (occurredOn: string) => void;
  onDelete: (row: TransactionRow) => void;
  workspaceId: string;
  refs: LedgerRefs;
}) {
  return (
    <Sheet open={!!row} onClose={onClose} title="Edit transaction"
      sub={row ? `${row.direction === "in" ? "Money in" : "Money out"} · added by ${SOURCE[row.created_via]}` : undefined}>
      {row && <EditForm key={row.id} row={row} onClose={onClose} onSaved={onSaved} onDelete={onDelete} workspaceId={workspaceId} refs={refs} />}
    </Sheet>
  );
}

function EditForm({ row, onClose, onSaved, onDelete, workspaceId, refs }: {
  row: TransactionRow;
  onClose: () => void;
  onSaved: (occurredOn: string) => void;
  onDelete: (row: TransactionRow) => void;
  workspaceId: string;
  refs: LedgerRefs;
}) {
  const locked = row.created_via === "import" || row.created_via === "connector";
  const [date, setDate] = useState(row.occurred_on);
  const [amount, setAmount] = useState(rupeesText(row.amount_minor));
  const [categoryId, setCategoryId] = useState(row.category_id ?? "");
  const [vendor, setVendor] = useState(row.vendors?.name ?? "");
  const [description, setDescription] = useState(row.description ?? "");
  const [notes, setNotes] = useState(row.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lock = useLock();
  const groups = categoryGroups(refs.categories);
  const unconfirmed = row.category_status === "suggested" || row.category_status === "uncategorized";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    let amountMinor: number | undefined;
    if (!locked) {
      amountMinor = parseRupees(amount) ?? undefined;
      if (!amountMinor) return setProblem(amountProblem(amount));
      const badDate = date === row.occurred_on ? null : dateProblem(date);
      if (badDate) return setProblem(badDate);
    }
    if (row.created_via === "manual" && !description.trim()) return setProblem("Say what the expense was for.");
    if (!lock.take()) return;
    setBusy(true);
    setProblem(null);
    try {
      await updateTransaction(workspaceId, refs, row.id, {
        occurredOn: locked ? undefined : date,
        amountMinor,
        categoryId: categoryId || null,
        confirmCategory: !!categoryId && (categoryId !== row.category_id || unconfirmed),
        vendor, description, notes,
      });
      onSaved(locked ? row.occurred_on : date);
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
      lock.release();
    }
  };

  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      {locked ? (
        <div className="flex items-center justify-between gap-4 rounded-xl bg-sunken px-4 py-3">
          <div>
            <div className="text-sm text-fg2">{dayLabel(row.occurred_on)}</div>
            <div className={`figure mt-1 text-2xl ${row.direction === "in" ? "text-gain" : ""}`}>
              {row.direction === "in" ? "+" : "-"}{moneyExact(row.amount_minor)}
            </div>
          </div>
          <p className="flex max-w-[15rem] items-start gap-1.5 text-xs text-fg3">
            <Lock className="mt-px h-3.5 w-3.5 flex-none" aria-hidden="true" />
            Amount and date come from {SOURCE[row.created_via]}, so they stay as the source reported them.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date">
            <input className="field" type="date" value={date} min={earliestEntryDate()} max={todayIST()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Amount (₹)">
            <input className="field tabular-nums" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" />
          </Field>
        </div>
      )}

      <Field label="Category" hint={row.category_status === "suggested" && categoryId === row.category_id ? "Suggested. Saving confirms it." : undefined}>
        <select className="field cursor-pointer" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          {!row.category_id && <option value="">Needs category</option>}
          <CategoryOptions groups={groups} />
        </select>
      </Field>
      <Field label={row.direction === "in" ? "Received from" : "Paid to"}>
        <VendorInput refs={refs} value={vendor} onChange={setVendor} id="edit-vendors" />
      </Field>
      <Field label="Description">
        <input className="field" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
      </Field>
      <Field label="Notes">
        <textarea className="field h-auto min-h-20 py-2.5" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
      </Field>
      <Problem text={problem} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="btn-quiet text-loss" onClick={() => onDelete(row)}>Delete</button>
        <span className="flex gap-2">
          <button type="button" className="btn-quiet" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
        </span>
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ delete
export function DeleteDialog({ row, onClose, onDeleted, workspaceId }: {
  row: TransactionRow | null;
  onClose: () => void;
  onDeleted: () => void;
  workspaceId: string;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lock = useLock();
  const close = () => { setProblem(null); setBusy(false); onClose(); };
  const confirm = async () => {
    if (!row || !lock.take()) return;
    setBusy(true);
    setProblem(null);
    try {
      await deleteTransaction(workspaceId, row.id);
      setBusy(false);
      onDeleted();
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
    } finally {
      lock.release();
    }
  };
  return (
    <Sheet open={!!row} onClose={close} title="Delete this transaction?"
      sub="It leaves the ledger and every figure built on it straight away. The audit log keeps a copy.">
      {row && (
        <div className="grid gap-4">
          <div className="flex items-center justify-between gap-4 rounded-xl bg-sunken px-4 py-3">
            <div className="min-w-0">
              <div className="truncate font-medium">{row.description ?? "No description"}</div>
              <div className="text-sm text-fg2">{dayLabel(row.occurred_on)}{row.categories ? ` · ${row.categories.name}` : ""}</div>
            </div>
            <div className={`whitespace-nowrap tabular-nums ${row.direction === "in" ? "text-gain" : ""}`}>
              {row.direction === "in" ? "+" : "-"}{moneyExact(row.amount_minor)}
            </div>
          </div>
          {row.created_via === "connector" && (
            <p className="text-sm text-fg2">Later syncs from the connector will not bring this line back.</p>
          )}
          <Problem text={problem} />
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-quiet" onClick={close} autoFocus>Keep it</button>
            <button type="button" className="btn-danger" onClick={confirm} disabled={busy}>{busy ? "Deleting…" : "Delete"}</button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
