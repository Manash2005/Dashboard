"use client";

import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { LogOut, Moon, Sun } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { visibleGroups, type NavItem } from "@/lib/nav";
import { useTheme } from "@/lib/theme";
import { Avatar, E_OUT } from "./kit";
import { Mark } from "./Logo";

type Props = {
  workspaceName: string;
  roleLabel: string;
  userId: string;
  userName: string;
  email: string;
  permissions: Set<string>;
  onSignOut: () => void;
  /** extra top-bar controls (the feedback button); absent in the design preview */
  actions?: React.ReactNode;
  /** Overrides the current path and link targets, for the design preview. */
  path?: string;
  linkFor?: (href: string) => string;
  children: React.ReactNode;
};

export function AppShell(props: Props) {
  const { workspaceName, roleLabel, userId, userName, email, permissions, onSignOut, children } = props;
  const pathname = usePathname();
  const active = props.path ?? pathname;
  const link = props.linkFor ?? ((h: string) => h);
  const groups = visibleGroups(permissions).map((g) => ({ ...g, items: g.items.map((i) => ({ ...i, to: link(i.href) })) }));
  const { dark, setPref } = useTheme();
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [active]);

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-[100rem] gap-[14px] p-2.5 sm:p-[14px] lg:h-[100dvh] lg:min-h-0 lg:overflow-hidden">
        {/* Sidebar, desktop */}
        <motion.aside
          aria-label="Primary"
          initial={{ opacity: 0, x: -24 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.7, ease: E_OUT }}
          className="panel thin-scroll hidden h-full w-[224px] flex-none flex-col overflow-y-auto overscroll-contain pb-[18px] pt-[22px] lg:flex xl:w-[252px]"
        >
          <Link href="/" className="flex items-center gap-3 rounded-full px-[26px]">
            <Mark size={36} />
            <span className="truncate font-display text-[21px] font-semibold tracking-[-0.03em]">Founder OS</span>
          </Link>
          <div className="mt-8">
            {groups.map((g, gi) => (
              <nav key={g.id} aria-labelledby={`nav-${g.id}`} className={gi ? "mt-5" : ""}>
                <p id={`nav-${g.id}`} className="px-7 pb-3 text-xs font-medium uppercase tracking-[0.06em] text-fg3">{g.label}</p>
                <ul>
                  {g.items.map(({ href, to, label, icon: Icon }) => {
                    const on = active.startsWith(href);
                    return (
                      <li key={href}>
                        <Link href={to} aria-current={on ? "page" : undefined}
                          className={`relative flex w-full items-center gap-3.5 px-7 py-2.5 text-base transition-colors duration-200 ${on ? "font-semibold text-fg1" : "text-fg2 hover:text-fg1"}`}>
                          {on && (
                            <motion.span layoutId="nav-rail" aria-hidden="true"
                              className="absolute left-0 top-1/2 h-10 w-[5px] -translate-y-1/2 rounded-r-md bg-primary"
                              transition={{ duration: 0.5, ease: [0.65, 0, 0.35, 1] }} />
                          )}
                          <Icon className={`h-[22px] w-[22px] flex-none transition-colors ${on ? "text-primary" : ""}`} strokeWidth={1.7} aria-hidden="true" />
                          {label}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </nav>
            ))}
          </div>
          <div className="swirl mx-[18px] mt-auto rounded-[20px] px-4 pb-4 pt-[18px]">
            <p className="text-xs uppercase tracking-[0.06em] text-[#b9d4c3]">Signed in to</p>
            <p className="mt-1 text-[19px] leading-[1.15] tracking-[-0.02em]">{workspaceName}</p>
            <p className="mt-1.5 text-xs text-[#b9d4c3]">{roleLabel}</p>
            <button type="button" onClick={onSignOut}
              className="mt-5 flex w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--forest-800)] p-2.5 text-[13.5px] font-semibold text-inherit transition-colors hover:bg-[var(--forest-700)]">
              <LogOut className="h-4 w-4" aria-hidden="true" />
              Sign out
            </button>
          </div>
        </motion.aside>

        <div className="flex min-w-0 flex-1 flex-col gap-2.5 sm:gap-[14px] lg:min-h-0">
          {/* Top bar */}
          <motion.header
            initial={{ opacity: 0, y: -14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, ease: E_OUT, delay: 0.08 }}
            className="panel relative z-30 flex items-center gap-2 rounded-[22px] p-2.5 sm:gap-3 sm:rounded-[26px] sm:px-4 sm:py-3"
          >
            <Link href="/" className="grid h-11 w-11 flex-none place-items-center lg:hidden" aria-label="Founder OS home">
              <Mark size={34} />
            </Link>
            <div className="min-w-0 px-1">
              <p className="truncate font-semibold leading-tight">{workspaceName}</p>
              <p className="truncate text-[13px] text-fg2">{roleLabel}</p>
            </div>
            <div className="ml-auto flex items-center gap-1.5 sm:gap-3">
              {props.actions}
              <motion.button type="button" whileHover={{ y: -2 }} onClick={() => setPref(dark ? "light" : "dark")}
                aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
                className="relative grid h-11 w-11 cursor-pointer place-items-center overflow-hidden rounded-full bg-surface sm:h-12 sm:w-12">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span key={dark ? "d" : "l"} initial={{ y: 8, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -8, opacity: 0 }} transition={{ duration: 0.3, ease: E_OUT }}>
                    {dark ? <Sun className="h-5 w-5" strokeWidth={1.8} /> : <Moon className="h-5 w-5" strokeWidth={1.8} />}
                  </motion.span>
                </AnimatePresence>
              </motion.button>
              <div className="flex items-center gap-3 rounded-full py-0.5 pl-0.5 pr-1.5" title={email}>
                <Avatar name={userName} id={userId} size={44} />
                <span className="hidden xl:grid">
                  <span className="max-w-[200px] truncate text-[15px] font-medium leading-tight">{userName}</span>
                  <span className="max-w-[200px] truncate text-[13px] text-fg2">{email}</span>
                </span>
              </div>
            </div>
          </motion.header>

          <main ref={mainRef} aria-labelledby="page-title"
            className="panel thin-scroll min-w-0 flex-1 rounded-[22px] px-2.5 pb-28 pt-6 sm:rounded-[26px] sm:px-[22px] lg:min-h-0 lg:overflow-y-auto lg:pb-[22px]">
            {children}
          </main>
        </div>
      </div>
      <TabBar groups={groups} active={active} onSignOut={onSignOut} />
    </MotionConfig>
  );
}

/** Phone and tablet: every page the user can open, plus Sign out. */
type Groups = { id: string; label: string; items: (NavItem & { to: string })[] }[];

function TabBar({ groups, active, onSignOut }: {
  groups: Groups;
  active: string;
  onSignOut: () => void;
}) {
  const items = groups.flatMap((g) => g.items);
  const cell = (on: boolean) =>
    `relative flex h-14 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-full text-[10px] font-semibold leading-none tracking-[-0.02em] min-[400px]:text-[10.5px] min-[400px]:tracking-normal transition-colors sm:text-[12.5px] ${on ? "text-primary-fg" : "text-fg2 hover:text-fg1"}`;

  return (
    <nav aria-label="Primary" className="fixed inset-x-0 bottom-3 z-40 flex justify-center px-4 pb-[env(safe-area-inset-bottom)] lg:hidden">
      <ul className="grid w-full max-w-[440px] gap-0.5 rounded-full bg-surface p-1.5 shadow-[0_0_0_1px_var(--border),0_18px_40px_-14px_rgb(19_26_21/0.35)]"
        style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr)) 2.75rem` }}>
        {items.map(({ href, to, label, short, icon: Icon }) => {
          const on = active.startsWith(href);
          return (
            <li key={href}>
              <Link href={to} aria-current={on ? "page" : undefined} aria-label={label} className={cell(on)}>
                {on && (
                  <motion.span layoutId="tab-pill" className="absolute inset-0 rounded-full bg-gradient-to-b from-[var(--forest-700)] to-[var(--forest-950)]"
                    transition={{ type: "spring", bounce: 0, duration: 0.45 }} />
                )}
                <Icon className="relative h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
                <span className="relative max-w-full truncate px-0.5" aria-hidden="true">{short ?? label}</span>
              </Link>
            </li>
          );
        })}
        <li>
          <button type="button" onClick={onSignOut} className={cell(false)} aria-label="Sign out" title="Sign out">
            <LogOut className="relative h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
          </button>
        </li>
      </ul>
    </nav>
  );
}
