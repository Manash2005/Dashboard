"use client";

import { Lock, Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { dayLabel, earliestEntryDate, moneyExact } from "@/lib/format";
import {
  ACCOUNT_GROUPS, CHANNEL_CHOICES, STRUCTURE_KEYS, landsIn, optionIndex, type AccountGroup, type AccountOption,
} from "@/lib/accounts";
import {
  addBankAccounts, addExpense, addSubCategory, categoryGroups, deleteTransaction, methodLabel,
  parseRupees, recordStockPurchase, rupeesText, todayIST, updateTransaction,
  type Category, type LedgerRefs, type PaymentMethod, type PaymentStatus,
} from "@/lib/ledger";
import { Field, Sheet } from "./Sheet";
import type { TransactionRow } from "./TransactionsTable";

const NEW = "__new";

export function CategoryOptions({ groups }: { groups: ReturnType<typeof categoryGroups> }) {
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

/**
 * Every category a line can go to: the new structure group by group (each option with its
 * sub-categories), then income and transfers, then the older categories still in use.
 */
export function StructureOptions({ categories, keepId }: { categories: Category[]; keepId?: string | null }) {
  const index = optionIndex(categories);
  const inStructure = new Set<string>();
  const groups = ACCOUNT_GROUPS.map((g) => ({
    g,
    items: g.options.flatMap((o) => {
      const cat = index.optionCategory(o.key);
      if (!cat) return [];
      const subs = index.subsOf(o.key);
      [cat, ...subs].forEach((c) => inStructure.add(c.id));
      return [{ id: cat.id, label: subs.length ? `${o.label} (general)` : o.label },
        ...subs.map((c) => ({ id: c.id, label: `${o.label} · ${c.name}` }))];
    }),
  }));
  categories.filter((c) => STRUCTURE_KEYS.has(c.system_key ?? "")).forEach((c) => inStructure.add(c.id));
  const rest = categoryGroups(categories.filter((c) => !inStructure.has(c.id)));
  const income = rest.filter((r) => r.root.kind === "revenue" || r.root.kind === "transfer");
  const older = rest.filter((r) => !(r.root.kind === "revenue" || r.root.kind === "transfer"))
    // older cost categories stay listed only while the line being edited uses one of them
    .filter((r) => !keepId || r.root.id === keepId || r.items.some((c) => c.id === keepId));
  return (
    <>
      {groups.map(({ g, items }) => items.length > 0 && (
        <optgroup key={g.key} label={g.label}>
          {items.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
        </optgroup>
      ))}
      {income.length > 0 && (
        <optgroup label="Income & transfers">
          {income.flatMap(({ root, items }) => [
            <option key={root.id} value={root.id}>{root.name}</option>,
            ...items.map((c) => <option key={c.id} value={c.id}>{`${root.name} · ${c.name}`}</option>),
          ])}
        </optgroup>
      )}
      {older.length > 0 && (
        <optgroup label="Older categories (to move)">
          {older.flatMap(({ root, items }) => [
            <option key={root.id} value={root.id}>{root.name}</option>,
            ...items.map((c) => <option key={c.id} value={c.id}>{`${root.name} · ${c.name}`}</option>),
          ])}
        </optgroup>
      )}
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

/** Opens the bank accounts dialog; `onAdded` gets the accounts once they are saved. */
export type AddAccounts = (onAdded: (added: PaymentMethod[]) => void) => void;

/**
 * The account the money left from. With no account saved yet the list is blocked and says so;
 * the plus button beside it adds accounts, which then show up here straight away.
 */
function PaidWith({ methods, value, onChange, onAddAccounts, current }: {
  methods: PaymentMethod[];
  value: string;
  onChange: (id: string) => void;
  onAddAccounts: AddAccounts;
  /** The line's account when it is no longer in use, so editing shows it rather than a blank. */
  current?: Pick<PaymentMethod, "id" | "name" | "masked_ref"> | null;
}) {
  const id = useId();
  const retired = current && !methods.some((m) => m.id === current.id) ? current : null;
  const none = methods.length === 0 && !retired;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-1.5 text-sm">
      <label htmlFor={id} className="font-medium text-fg2">Paid with</label>
      <div className="grid grid-cols-[minmax(0,1fr)_2.75rem] gap-2">
        <select id={id} className="field w-full min-w-0 cursor-pointer disabled:cursor-not-allowed disabled:text-fg3"
          value={none ? "" : value} onChange={(e) => onChange(e.target.value)} disabled={none}>
          {none ? <option value="">Add your bank account</option> : (
            <>
              <option value="">Choose an account</option>
              {methods.map((m) => <option key={m.id} value={m.id}>{methodLabel(m)}</option>)}
              {retired && <option value={retired.id}>{methodLabel(retired)} (no longer in use)</option>}
            </>
          )}
        </select>
        <button type="button" className="btn-quiet h-11 w-11 px-0" aria-label="Add bank accounts" title="Add bank accounts"
          onClick={() => onAddAccounts((added) => { if (added.length === 1) onChange(added[0].id); })}>
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function Problem({ text }: { text: string | null }) {
  return text ? <p role="alert" className="rounded-xl bg-loss-tint px-3.5 py-2.5 text-sm text-loss">{text}</p> : null;
}

// ------------------------------------------------------------------ add expense
/** Where a saved line now sits, so the page can keep it in view. */
export type Saved = { occurredOn: string; categoryId: string | null; description: string; paymentMethodId: string | null };

const CHIP = "flex min-h-11 cursor-pointer items-center rounded-xl bg-sunken px-3.5 py-2 text-left font-medium text-fg2 transition-colors hover:text-fg1 has-[:checked]:bg-primary-tint has-[:checked]:text-primary-text has-[:checked]:shadow-[inset_0_0_0_1.5px_var(--primary)] has-[:focus-visible]:shadow-[0_0_0_3px_var(--ring)]";

/** Channels that split costs: only order and marketing costs can belong to one channel. */
const splitsByChannel = (group: AccountGroup) => group.key === "g_selling" || group.key === "g_marketing";

/** Paid or To pay: a bill not paid yet counts in the MIS now and in cash once it is paid. */
function PaidStatus({ value, onChange, name }: { value: PaymentStatus; onChange: (v: PaymentStatus) => void; name: string }) {
  return (
    <fieldset className="grid content-start gap-1.5 text-sm">
      <legend className="mb-1.5 font-medium text-fg2">Status</legend>
      <div className="grid grid-cols-2 gap-2">
        {([["paid", "Paid"], ["to_pay", "To pay"]] as const).map(([id, label]) => (
          <label key={id} className={CHIP}>
            <input type="radio" name={name} value={id} checked={value === id} className="sr-only" onChange={() => onChange(id)} />
            {label}
          </label>
        ))}
      </div>
      {value === "to_pay" && <span className="text-xs text-fg3">Counts in the MIS on its date, and in cash once you mark it paid under Accounting.</span>}
    </fieldset>
  );
}

function ChannelFields({ channel, setChannel, eventName, setEventName, showChannel, showEvent, listId, events }: {
  channel: string; setChannel: (v: string) => void; eventName: string; setEventName: (v: string) => void;
  showChannel: boolean; showEvent: boolean; listId: string; events: string[];
}) {
  if (!showChannel && !showEvent) return null;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {showChannel && (
        <Field label="Channel" hint={channel === "common" ? "Shared by every channel; not split." : "Counts in this channel's figures."}>
          <select className="field cursor-pointer" value={channel} onChange={(e) => setChannel(e.target.value)}>
            {CHANNEL_CHOICES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </Field>
      )}
      {showEvent && (
        <Field label="Event name" hint="Lines with the same name add up to the cost of that event.">
          <input className="field" list={listId} value={eventName} onChange={(e) => setEventName(e.target.value)} maxLength={120}
            placeholder="e.g. Dilli Haat, March" autoComplete="off" />
          <datalist id={listId}>{events.map((e) => <option key={e} value={e} />)}</datalist>
        </Field>
      )}
    </div>
  );
}

/** A plain number of rupees, or zero when left blank; null when it is not an amount. */
const optionalRupees = (text: string) => (text.trim() === "" ? 0 : parseRupees(text));

function StockFields({ refs, methods, onAddAccounts, date, vendor, setVendor, methodId, setMethodId, status, onSave, onClose, busy }: {
  refs: LedgerRefs; methods: PaymentMethod[]; onAddAccounts: AddAccounts; date: string;
  vendor: string; setVendor: (v: string) => void; methodId: string; setMethodId: (v: string) => void;
  status: PaymentStatus; busy: boolean; onClose: () => void;
  onSave: (p: { invoiceNo: string; invoiceTotalMinor: number; gstMinor: number; gstClaimed: boolean }) => Promise<string | null>;
}) {
  const [invoiceNo, setInvoiceNo] = useState("");
  const [total, setTotal] = useState("");
  const [gst, setGst] = useState("");
  const [claimed, setClaimed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    const totalMinor = parseRupees(total);
    if (!totalMinor) return setProblem(total.trim() ? amountProblem(total) : "Enter the invoice total.");
    const gstMinor = optionalRupees(gst);
    if (gstMinor === null) return setProblem("Enter the GST in rupees, or leave it blank.");
    if (gstMinor >= totalMinor) return setProblem("The GST must be less than the invoice total.");
    if (claimed && gstMinor === 0) return setProblem("Enter the GST on the invoice to claim its credit.");
    const badDate = dateProblem(date);
    if (badDate) return setProblem(badDate);
    setProblem(await onSave({ invoiceNo, invoiceTotalMinor: totalMinor, gstMinor, gstClaimed: claimed }));
  };

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Supplier"><VendorInput refs={refs} value={vendor} onChange={setVendor} id="stock-vendors" /></Field>
        <Field label="Invoice no (optional)">
          <input className="field" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} maxLength={60} placeholder="e.g. ST/2026/118" autoComplete="off" />
        </Field>
        <Field label="Invoice total (₹)" hint="Everything on the invoice, GST included.">
          <input className="field tabular-nums" inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} placeholder="0.00" autoComplete="off" />
        </Field>
        <Field label="GST on the invoice (₹)">
          <input className="field tabular-nums" inputMode="decimal" value={gst} onChange={(e) => setGst(e.target.value)} placeholder="0" autoComplete="off" />
        </Field>
      </div>
      <fieldset className="grid content-start gap-1.5 text-sm">
        <legend className="mb-1.5 font-medium text-fg2">Claim GST credit</legend>
        <div className="grid grid-cols-2 gap-2 sm:max-w-[20rem]">
          {([[true, "Yes"], [false, "No"]] as const).map(([v, label]) => (
            <label key={label} className={CHIP}>
              <input type="radio" name="stock-gst-claim" checked={claimed === v} className="sr-only" onChange={() => setClaimed(v)} />
              {label}
            </label>
          ))}
        </div>
        <span className="text-xs text-fg3">
          {claimed ? "The GST is saved on its own as GST paid; the rest is the stock purchase." : "The whole invoice total is the stock purchase."}
        </span>
      </fieldset>
      <PaidWith methods={methods} value={methodId} onChange={setMethodId} onAddAccounts={onAddAccounts} />
      {status === "to_pay" && <p className="text-xs text-fg3">It shows under To pay on the Accounting page until you mark it paid.</p>}
      <Problem text={problem} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-quiet" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save stock purchase"}</button>
      </div>
    </div>
  );
}

export function ExpenseDialog({ open, onClose, onSaved, workspaceId, userId, refs, methods, onAddAccounts, initialGroup }: {
  open: boolean;
  /** The group picked when the form opens, e.g. "g_stock" from Accounting. */
  initialGroup?: string;
  onClose: () => void;
  onSaved: (saved: Saved) => void;
  workspaceId: string;
  userId: string;
  refs: LedgerRefs;
  methods: PaymentMethod[];
  onAddAccounts: AddAccounts;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Add expense"
      sub="Costs no connector brings in: pick where it belongs, and the MIS and Accounting pages add it up.">
      <ExpenseForm key={initialGroup ?? "any"} onClose={onClose} onSaved={onSaved} workspaceId={workspaceId} userId={userId} refs={refs}
        methods={methods} onAddAccounts={onAddAccounts} initialGroup={initialGroup} />
    </Sheet>
  );
}

function ExpenseForm({ onClose, onSaved, workspaceId, userId, refs, methods, onAddAccounts, initialGroup }: {
  initialGroup?: string;
  onClose: () => void;
  onSaved: (saved: Saved) => void;
  workspaceId: string;
  userId: string;
  refs: LedgerRefs;
  methods: PaymentMethod[];
  onAddAccounts: AddAccounts;
}) {
  const start = ACCOUNT_GROUPS.find((g) => g.key === initialGroup) ?? ACCOUNT_GROUPS[0];
  const [groupKey, setGroupKey] = useState(start.key);
  const [optionKey, setOptionKey] = useState(start.options[0].key);
  const [subId, setSubId] = useState("");
  const [newSub, setNewSub] = useState("");
  const [channel, setChannel] = useState("common");
  const [eventName, setEventName] = useState("");
  const [status, setStatus] = useState<PaymentStatus>("paid");
  const [date, setDate] = useState(todayIST());
  const [amount, setAmount] = useState("");
  const [vendor, setVendor] = useState("");
  const [methodId, setMethodId] = useState("");
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
    const lock = useLock();

  const index = optionIndex(refs.categories);
  const group = ACCOUNT_GROUPS.find((g) => g.key === groupKey)!;
  const option = group.options.find((o) => o.key === optionKey) ?? group.options[0];
  const optionCat = index.optionCategory(option.key);
  const subs = index.subsOf(option.key);
  const isEvent = option.key === "mkt_offline_events";
  const showChannel = splitsByChannel(group);
  const pickGroup = (g: AccountGroup) => {
    setGroupKey(g.key); pickOption(g.options[0]);
    if (!splitsByChannel(g)) setChannel("common");
  };
  const pickOption = (o: AccountOption) => {
    setOptionKey(o.key); setSubId(""); setNewSub("");
    setChannel(o.key === "mkt_offline_events" ? "offline" : "common");
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!optionCat) return setProblem("This workspace does not have this option yet. Reload the page and try again.");
    const amountMinor = parseRupees(amount);
    if (!amountMinor) return setProblem(amountProblem(amount));
    const badDate = dateProblem(date);
    if (badDate) return setProblem(badDate);
    if (subId === NEW && !newSub.trim()) return setProblem("Name the new sub-category.");
    if (!description.trim()) return setProblem("Say what the expense was for.");
    if (!lock.take()) return;
    setBusy(true);
    setProblem(null);
    try {
      const catId = subId === NEW ? (await addSubCategory(workspaceId, refs, optionCat, newSub)).id : subId || optionCat.id;
      await addExpense(workspaceId, userId, refs, {
        occurredOn: date, amountMinor, categoryId: catId, vendor, paymentMethodId: methodId, description, notes,
        direction: option.moneyIn ? "in" : "out",
        channel: showChannel ? channel : "common", eventName: isEvent || channel === "offline" ? eventName : "",
        paymentStatus: option.moneyIn ? "paid" : status,
      });
      onSaved({ occurredOn: date, categoryId: catId, description: description.trim(), paymentMethodId: methodId || null });
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
      lock.release();
    }
  };

  // A stock invoice: saved as its Stock purchase line (and GST paid line when the credit is claimed).
  const saveStock = async (p: { invoiceNo: string; invoiceTotalMinor: number; gstMinor: number; gstClaimed: boolean }) => {
    if (!lock.take()) return null;
    setBusy(true);
    try {
      const saved = await recordStockPurchase(workspaceId, refs, {
        purchasedOn: date, ...p, vendor, paymentMethodId: methodId, paymentStatus: status, notes,
      });
      onSaved({ occurredOn: date, categoryId: optionCat?.id ?? null, description: `Stock purchase ${moneyExact(saved.invoice_total_minor)}`, paymentMethodId: methodId || null });
      return null;
    } catch (err) {
      setBusy(false);
      lock.release();
      return (err as Error).message;
    }
  };

  const isStock = option.key === "stock_purchase";
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <fieldset className="grid gap-1.5 text-sm">
        <legend className="mb-1.5 font-medium text-fg2">Group</legend>
        <div className="grid grid-cols-2 gap-2">
          {ACCOUNT_GROUPS.map((g) => (
            <label key={g.key} className={CHIP}>
              <input type="radio" name="expense-group" value={g.key} checked={groupKey === g.key} className="sr-only" onChange={() => pickGroup(g)} />
              <span className="grid">
                <span>{g.label}</span>
                <span className="text-xs font-normal text-fg3">{g.plain}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {group.options.length > 1 && (
        <fieldset className="grid gap-1.5 text-sm">
          <legend className="mb-1.5 font-medium text-fg2">Option</legend>
          <div className="flex flex-wrap gap-2">
            {group.options.map((o) => (
              <label key={o.key} className={`${CHIP} min-h-9 rounded-full py-1.5`}>
                <input type="radio" name="expense-option" value={o.key} checked={option.key === o.key} className="sr-only" onChange={() => pickOption(o)} />
                {o.label}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <p className="text-xs text-fg3">{option.hint} <span className="text-fg2">Lands in: {group.lands} → {option.label}.</span></p>

      {!isStock && (
        <>
          <Field label="Sub-category (optional)" hint="Only for your own view: the MIS adds up by option, so a sub-category never changes the totals.">
            <select className="field cursor-pointer" value={subId} onChange={(e) => setSubId(e.target.value)}>
              <option value="">{option.label} (general)</option>
              {subs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              <option value={NEW}>+ New sub-category…</option>
            </select>
          </Field>
          {subId === NEW && (
            <Field label={`New sub-category under ${option.label}`} hint="It becomes a choice for the next expense too.">
              <input className="field" value={newSub} onChange={(e) => setNewSub(e.target.value)} maxLength={60} placeholder={option.example} autoFocus />
            </Field>
          )}
          <ChannelFields channel={channel} setChannel={setChannel} eventName={eventName} setEventName={setEventName}
            showChannel={showChannel} showEvent={isEvent || channel === "offline"} listId="expense-events" events={refs.events} />
        </>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={status === "to_pay" && !option.moneyIn ? "Bill date" : "Date"}>
          <input className="field" type="date" value={date} min={earliestEntryDate()} max={todayIST()} onChange={(e) => setDate(e.target.value)} required />
        </Field>
        {!option.moneyIn && <PaidStatus value={status} onChange={setStatus} name="expense-status" />}
      </div>

      {isStock ? (
        <StockFields refs={refs} methods={methods} onAddAccounts={onAddAccounts} date={date}
          vendor={vendor} setVendor={setVendor} methodId={methodId} setMethodId={setMethodId} status={status}
          busy={busy} onSave={saveStock} onClose={onClose} />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Amount (₹)">
              <input className="field tabular-nums" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00" required autoComplete="off" />
            </Field>
            <Field label={option.moneyIn ? "Received from" : "Paid to"}>
              <VendorInput refs={refs} value={vendor} onChange={setVendor} id="expense-vendors" />
            </Field>
          </div>
          <PaidWith methods={methods} value={methodId} onChange={setMethodId} onAddAccounts={onAddAccounts} />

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
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Adding…" : option.moneyIn ? "Add money in" : "Add expense"}</button>
          </div>
        </>
      )}
    </form>
  );
}

// ------------------------------------------------------------------ edit
const SOURCE: Record<string, string> = { import: "a bank import", connector: "a connector", assistant: "the assistant", manual: "the app" };

export function EditDialog({ row, onClose, onSaved, onDelete, workspaceId, refs, methods, onAddAccounts }: {
  row: TransactionRow | null;
  onClose: () => void;
  onSaved: (saved: Saved) => void;
  onDelete: (row: TransactionRow) => void;
  workspaceId: string;
  refs: LedgerRefs;
  methods: PaymentMethod[];
  onAddAccounts: AddAccounts;
}) {
  return (
    <Sheet open={!!row} onClose={onClose} title="Edit transaction"
      sub={row ? `${row.direction === "in" ? "Money in" : "Money out"} · added by ${SOURCE[row.created_via]}` : undefined}>
      {row && <EditForm key={row.id} row={row} onClose={onClose} onSaved={onSaved} onDelete={onDelete} workspaceId={workspaceId} refs={refs}
        methods={methods} onAddAccounts={onAddAccounts} />}
    </Sheet>
  );
}

function EditForm({ row, onClose, onSaved, onDelete, workspaceId, refs, methods, onAddAccounts }: {
  row: TransactionRow;
  onClose: () => void;
  onSaved: (saved: Saved) => void;
  onDelete: (row: TransactionRow) => void;
  workspaceId: string;
  refs: LedgerRefs;
  methods: PaymentMethod[];
  onAddAccounts: AddAccounts;
}) {
  // A stock purchase line carries the total of its purchase record: change it by deleting and re-entering.
  const stockLine = row.stock_purchase === true;
  const locked = row.created_via === "import" || row.created_via === "connector" || stockLine;
  const [date, setDate] = useState(row.occurred_on);
  const [amount, setAmount] = useState(rupeesText(row.amount_minor));
  const [categoryId, setCategoryId] = useState(row.category_id ?? "");
  const [vendor, setVendor] = useState(row.vendors?.name ?? "");
  const [methodId, setMethodId] = useState(row.payment_method_id ?? "");
  const [description, setDescription] = useState(row.description ?? "");
  const [notes, setNotes] = useState(row.notes ?? "");
  const [channel, setChannel] = useState(row.channel ?? "common");
  const [eventName, setEventName] = useState(row.event_name ?? "");
  const [status, setStatus] = useState<PaymentStatus>(row.payment_status ?? "paid");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lock = useLock();
  const index = optionIndex(refs.categories);
  const unconfirmed = row.category_status === "suggested" || row.category_status === "uncategorized";
  const optionKey = index.keyOf(categoryId);
  const where = landsIn(optionKey);
  const group = where?.option?.group;
  const isOut = row.direction === "out";
  const showChannel = isOut && !!group && (group.key === "g_selling" || group.key === "g_marketing");
  const showEvent = isOut && (optionKey === "mkt_offline_events" || channel === "offline");
  const suggested = row.suggested_category_id && row.suggested_category_id !== categoryId
    ? index.byId.get(row.suggested_category_id) : undefined;
  const suggestedKey = suggested ? index.keyOf(suggested.id) : null;
  /** Picking Offline events makes the line an offline cost, as in the Add form. */
  const pickCategory = (id: string) => {
    setCategoryId(id);
    if (index.keyOf(id) === "mkt_offline_events" && channel === "common") setChannel("offline");
  };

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
        paymentMethodId: methodId === (row.payment_method_id ?? "") ? undefined : methodId || null,
        tags: isOut ? { channel: showChannel ? channel : "common", eventName: showEvent ? eventName : "", paymentStatus: status } : undefined,
        paidOn: isOut && status === "paid" && row.payment_status === "to_pay" ? todayIST() : undefined,
      });
      onSaved({
        occurredOn: locked ? row.occurred_on : date, categoryId: categoryId || null, description: description.trim(),
        paymentMethodId: methodId || null,
      });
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
            {stockLine
              ? "Amount and date come from its stock purchase. To change them, delete this line and record the purchase again."
              : `Amount and date come from ${SOURCE[row.created_via]}, so they stay as the source reported them.`}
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

      {suggested && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-info-tint px-3.5 py-2.5 text-sm text-info">
          <span>Suggested new home: <strong>{landsIn(suggestedKey)?.option?.label ?? suggested.name}{suggested.system_key ? "" : ` · ${suggested.name}`}</strong>. It stays where it is until you choose.</span>
          <button type="button" className="btn-quiet btn-sm" onClick={() => pickCategory(suggested.id)}>Use it</button>
        </div>
      )}
      <Field label="Category" hint={
        row.category_status === "suggested" && categoryId === row.category_id ? "Suggested. Saving confirms it."
          : where?.option ? `Lands in: ${where.option.group.lands} → ${where.option.label}.`
            : where?.older ? "An older category: it counts under Operating Expenses, as older categories to confirm, until you move it." : undefined}>
        <select className="field cursor-pointer" value={categoryId} onChange={(e) => pickCategory(e.target.value)}>
          {!row.category_id && <option value="">Needs category</option>}
          <StructureOptions categories={refs.categories} keepId={row.category_id} />
        </select>
      </Field>
      {isOut && (
        <>
          <ChannelFields channel={channel} setChannel={setChannel} eventName={eventName} setEventName={setEventName}
            showChannel={showChannel} showEvent={showEvent} listId="edit-events" events={refs.events} />
          <PaidStatus value={status} onChange={setStatus} name="edit-status" />
        </>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={row.direction === "in" ? "Received from" : "Paid to"}>
          <VendorInput refs={refs} value={vendor} onChange={setVendor} id="edit-vendors" />
        </Field>
        <PaidWith methods={methods} value={methodId} onChange={setMethodId} onAddAccounts={onAddAccounts}
          current={row.payment_method_id && row.payment_methods ? { id: row.payment_method_id, ...row.payment_methods } : null} />
      </div>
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

// ------------------------------------------------------------------ bank accounts
const MAX_ACCOUNTS = 20;
let rowKey = 0;
const blankAccount = () => ({ key: ++rowKey, name: "", last4: "" });
const normName = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

export function AccountsDialog({ open, onClose, onAdded, workspaceId, methods }: {
  open: boolean;
  onClose: () => void;
  onAdded: (added: PaymentMethod[]) => void;
  workspaceId: string;
  methods: PaymentMethod[];
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Add bank accounts"
      sub="The accounts you pay from. Add as many as you need; each one becomes a choice under Paid with.">
      <AccountsForm onClose={onClose} onAdded={onAdded} workspaceId={workspaceId} methods={methods} />
    </Sheet>
  );
}

function AccountsForm({ onClose, onAdded, workspaceId, methods }: {
  onClose: () => void;
  onAdded: (added: PaymentMethod[]) => void;
  workspaceId: string;
  methods: PaymentMethod[];
}) {
  const [rows, setRows] = useState(() => [blankAccount()]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lock = useLock();
  const lastName = useRef<HTMLInputElement>(null);
  // Put the cursor in the last name box: on opening, after "Add another account" and after a remove. A timer,
  // because the dialog moves focus to its first button once it opens, after this form has mounted.
  const focusLast = useRef(true);
  useEffect(() => {
    if (!focusLast.current) return;
    const t = setTimeout(() => { lastName.current?.focus(); focusLast.current = false; }, 0);
    return () => clearTimeout(t);
  }, [rows.length]);
  const set = (key: number, patch: Partial<{ name: string; last4: string }>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  /** Null when every filled-in row can be saved, else what to fix. Blank rows are skipped. */
  const check = (filled: { n: number; name: string; last4: string }[]): string | null => {
    if (!filled.length) return "Enter the name of at least one account.";
    const seen = new Map<string, number>();
    for (const r of filled) {
      if (!r.name.trim()) return `Name account ${r.n}, for example HDFC Current.`;
      if (r.last4 && !/^\d{4}$/.test(r.last4)) {
        return /^\d{5,}$/.test(r.last4)
          ? `For account ${r.n}, enter only the last 4 digits, never the full account number.`
          : `The last 4 digits of account ${r.n} should be four numbers, like 4821.`;
      }
      const key = normName(r.name);
      if (seen.has(key)) return `Accounts ${seen.get(key)} and ${r.n} have the same name. Give each its own.`;
      seen.set(key, r.n);
      const saved = methods.find((m) => normName(m.name) === key);
      if (saved) return `"${saved.name}" is already saved. Choose it under Paid with, or give account ${r.n} another name.`;
    }
    return null;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const filled = rows
      .map((r, i) => ({ n: i + 1, name: r.name, last4: r.last4.replace(/[\s-]/g, "") }))
      .filter((r) => r.name.trim() || r.last4);
    const bad = check(filled);
    if (bad) return setProblem(bad);
    if (!lock.take()) return;
    setBusy(true);
    setProblem(null);
    try {
      onAdded(await addBankAccounts(workspaceId, filled));
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
      lock.release();
    }
  };

  const count = rows.filter((r) => r.name.trim()).length;
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      {methods.length > 0 && (
        <p className="text-sm text-fg2">Already saved: {methods.map(methodLabel).join(", ")}</p>
      )}
      <div className="grid gap-2">
        <div className="grid grid-cols-[minmax(0,1fr)_6.5rem_2.25rem] gap-2 text-sm font-medium text-fg2">
          <span>Account name</span>
          <span>Last 4 digits</span>
        </div>
        {rows.map((r, i) => (
          <div key={r.key} className="grid grid-cols-[minmax(0,1fr)_6.5rem_2.25rem] items-center gap-2">
            <input className="field min-w-0" value={r.name} onChange={(e) => set(r.key, { name: e.target.value })}
              aria-label={`Account ${i + 1} name`} placeholder="e.g. HDFC Current" maxLength={60} autoComplete="off"
              ref={i === rows.length - 1 ? lastName : undefined} />
            <input className="field min-w-0 tabular-nums" value={r.last4} onChange={(e) => set(r.key, { last4: e.target.value })}
              aria-label={`Account ${i + 1} last 4 digits (optional)`} placeholder="4821" inputMode="numeric" maxLength={24} autoComplete="off" />
            {rows.length > 1 ? (
              <button type="button" aria-label={`Remove account ${i + 1}`} title="Remove"
                className="grid h-9 w-9 cursor-pointer place-items-center rounded-full text-fg2 transition-colors hover:bg-loss-tint hover:text-loss"
                onClick={() => { focusLast.current = true; setRows((rs) => rs.filter((x) => x.key !== r.key)); }}>
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : <span />}
          </div>
        ))}
        <span className="text-xs text-fg3">The last 4 digits are optional and tell similar accounts apart. Never enter the full number.</span>
      </div>
      <button type="button" className="btn-quiet btn-sm justify-self-start" disabled={rows.length >= MAX_ACCOUNTS}
        onClick={() => { focusLast.current = true; setRows((rs) => [...rs, blankAccount()]); }}>
        <Plus className="h-4 w-4" aria-hidden="true" /> Add another account
      </button>
      <Problem text={problem} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-quiet" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : count > 1 ? `Save ${count} accounts` : "Save account"}
        </button>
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
          {row.stock_purchase === true && (
            <p className="rounded-xl bg-attention-tint px-3.5 py-2.5 text-sm text-attention">
              This line belongs to a stock purchase. Deleting it removes the whole invoice, its GST paid line too when
              the GST credit was claimed. Record the invoice again to correct it.
            </p>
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
