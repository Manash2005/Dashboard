/** Founder OS mark: three ruled ledger lines and a closing dot, on forest. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="flex-none">
      <rect width="32" height="32" rx="9" fill="var(--forest-700)" />
      <g fill="#f2f8f4">
        <rect x="7" y="8" width="18" height="3.5" rx="1.75" />
        <rect x="7" y="14.25" width="13" height="3.5" rx="1.75" />
        <rect x="7" y="20.5" width="8" height="3.5" rx="1.75" />
        <circle cx="22.5" cy="22.25" r="2.5" />
      </g>
    </svg>
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <Mark size={size} />
      <span className="font-display text-lg font-semibold tracking-[-0.02em]">Founder OS</span>
    </span>
  );
}
