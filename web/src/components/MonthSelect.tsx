import { MONTHS_SHOWN, monthLabel, recentMonths } from "@/lib/format";

export function MonthSelect({ value, onChange }: { value: string; onChange: (month: string) => void }) {
  return (
    <select aria-label="Month" className="field cursor-pointer rounded-full bg-surface pr-9 shadow-card" value={value}
      onChange={(e) => onChange(e.target.value)}>
      {recentMonths(MONTHS_SHOWN).map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
    </select>
  );
}
