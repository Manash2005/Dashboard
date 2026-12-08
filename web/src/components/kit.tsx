"use client";

// Shared building blocks in the Forest style: rounded cards on a muted board,
// a rising page title, pill segmented controls. Motion respects reduced motion.
import { motion, type Variants } from "motion/react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { useId } from "react";

export const E_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];
export const E_P4: [number, number, number, number] = [0.16, 1, 0.3, 1];
export const E_IN: [number, number, number, number] = [0.4, 0, 1, 1];
export const E_INOUT: [number, number, number, number] = [0.65, 0, 0.35, 1];

export const pageV: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.06, delayChildren: 0.08 } },
};
export const cardV: Variants = {
  hidden: { opacity: 0, y: 28, scale: 0.985 },
  show: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.7, ease: E_OUT } },
};
export const fadeV: Variants = {
  hidden: { opacity: 0, y: 10 },
  show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: E_OUT } },
};
export const rowV: Variants = {
  hidden: { opacity: 0, x: 18 },
  show: (i: number) => ({ opacity: 1, x: 0, transition: { duration: 0.5, ease: E_OUT, delay: 0.3 + i * 0.04 } }),
};

/** Wrap a page's content so its cards rise in one after another. */
export function Page({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <motion.div variants={pageV} initial="hidden" animate="show" className={className}>
      {children}
    </motion.div>
  );
}

function RiseTitle({ text, id }: { text: string; id?: string }) {
  let n = 0;
  return (
    <h1 id={id} aria-label={text} className="page-title">
      {text.split(" ").map((w, wi) => (
        <span key={wi}>
          {wi > 0 ? " " : null}
          <span aria-hidden="true" className="-mb-[0.08em] inline-block overflow-hidden pb-[0.08em] align-top">
            {[...w].map((c, ci) => {
              const i = n++;
              return (
                <motion.span key={ci} className="inline-block" initial={{ y: "115%" }} animate={{ y: "0%" }}
                  transition={{ duration: 0.8, ease: E_P4, delay: 0.04 + i * 0.022 }}>
                  {c}
                </motion.span>
              );
            })}
          </span>
        </span>
      ))}
    </h1>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 px-1 sm:mb-6 sm:px-0">
      <div>
        <RiseTitle text={title} id="page-title" />
        {sub && <motion.p variants={fadeV} className="mt-1.5 text-fg2">{sub}</motion.p>}
      </div>
      {children && (
        <motion.div variants={fadeV} className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
          {children}
        </motion.div>
      )}
    </div>
  );
}

type CardProps = {
  children: React.ReactNode;
  className?: string;
  label?: string;
  labelledBy?: string;
  lift?: boolean;
  style?: React.CSSProperties;
};

export function Card({ children, className = "", label, labelledBy, lift, style }: CardProps) {
  return (
    <motion.section
      variants={cardV}
      aria-label={label}
      aria-labelledby={labelledBy}
      style={style}
      whileHover={lift ? { y: -4, transition: { duration: 0.45, ease: E_OUT } } : undefined}
      className={`card ${className}`}
    >
      {children}
    </motion.section>
  );
}

export function CardTitle({ children, id }: { children: React.ReactNode; id?: string }) {
  return <h2 id={id} className="section-title">{children}</h2>;
}

/** Round arrow link in a card corner, rotates on hover. */
export function CornerLink({ href, label, onDark }: { href: string; label: string; onDark?: boolean }) {
  return (
    <Link
      href={href}
      aria-label={label}
      className={`grid h-[34px] w-[34px] flex-none place-items-center rounded-full transition-[transform,background-color,color] duration-300 ease-[cubic-bezier(.22,1,.36,1)] hover:rotate-45 sm:h-[38px] sm:w-[38px] ${
        onDark
          ? "bg-[#f1f8f3] text-[var(--forest-950)] hover:bg-[var(--forest-400)]"
          : "shadow-[inset_0_0_0_1.5px_currentColor] hover:bg-fg1 hover:text-surface"
      }`}
    >
      <ArrowUpRight className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
    </Link>
  );
}

export function Segmented<T extends string>({ options, value, onChange, label }: {
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  const id = useId();
  return (
    <div role="group" aria-label={label}
      className="relative inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-surface p-[5px] shadow-card [scrollbar-width:none]">
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button key={o.id} type="button" aria-pressed={on} onClick={() => onChange(o.id)}
            className={`relative h-9 flex-none cursor-pointer whitespace-nowrap rounded-full px-4 text-sm font-medium transition-colors duration-200 ${on ? "text-primary-fg" : "text-fg2 hover:text-fg1"}`}>
            {on && (
              <motion.span layoutId={`${id}-pill`} className="absolute inset-0 rounded-full bg-gradient-to-b from-[var(--forest-700)] to-[var(--forest-950)]"
                transition={{ type: "spring", bounce: 0, duration: 0.45 }} />
            )}
            <span className="relative">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

const TINTS = ["#f6c6c2", "#cdeccf", "#cfd6f7", "#f5dfb5", "#e5d3f5", "#c9ebf0", "#f4c9b4", "#d8eccb"];

export const initials = (name: string) =>
  name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

/** Pastel tint picked from the id, so a person keeps the same color everywhere. */
export function tintFor(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length];
}

export function Avatar({ name, id, size = 44 }: { name: string; id: string; size?: number }) {
  return (
    <span aria-hidden="true"
      className="grid flex-none place-items-center rounded-full font-semibold tracking-[0.02em] text-[rgb(19_26_21/0.78)]"
      style={{ width: size, height: size, background: tintFor(id), fontSize: Math.round(size * 0.31) }}>
      {initials(name)}
    </span>
  );
}

export function Note({ children, tone = "plain" }: { children: React.ReactNode; tone?: "plain" | "error" }) {
  return (
    <motion.p variants={fadeV} className={`card text-sm ${tone === "error" ? "text-loss" : "text-fg2"}`}>
      {children}
    </motion.p>
  );
}
