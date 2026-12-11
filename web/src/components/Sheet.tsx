"use client";

// A modal panel on the native <dialog> element: the browser traps focus,
// makes the page behind inert and closes on Escape. Never window.confirm.
import { motion } from "motion/react";
import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { E_OUT } from "./kit";

export function Sheet({ open, onClose, title, sub, children, wide }: {
  open: boolean;
  /** a wider panel, for tables */
  wide?: boolean;
  onClose: () => void;
  title: string;
  sub?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className={`m-auto max-h-[calc(100dvh-24px)] ${wide ? "w-[min(1100px,calc(100vw-24px))]" : "w-[min(560px,calc(100vw-24px))]"} overflow-visible bg-transparent p-0 text-fg1 backdrop:bg-[rgb(8_18_12/0.5)] backdrop:backdrop-blur-[2px]`}>
      {open && (
        <motion.div initial={{ opacity: 0, y: 18, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.45, ease: E_OUT }}
          className="thin-scroll max-h-[calc(100dvh-24px)] overflow-y-auto rounded-[24px] bg-surface p-5 shadow-pop sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 id={id} className="font-display text-[22px] font-semibold tracking-[-0.03em]">{title}</h2>
              {sub && <p className="mt-1 text-sm text-fg2">{sub}</p>}
            </div>
            <button type="button" onClick={onClose} aria-label="Close"
              className="grid h-9 w-9 flex-none cursor-pointer place-items-center rounded-full text-fg2 transition-colors hover:bg-sunken hover:text-fg1">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          {children}
        </motion.div>
      )}
    </dialog>
  );
}

export function Field({ label, hint, children, className = "" }: {
  label: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={`grid content-start gap-1.5 text-sm ${className}`}>
      <span className="font-medium text-fg2">{label}</span>
      {children}
      {hint && <span className="text-xs text-fg3">{hint}</span>}
    </label>
  );
}
