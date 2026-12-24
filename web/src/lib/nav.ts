import { BookOpenCheck, ChartNoAxesColumn, LayoutDashboard, Plug, ReceiptText, ShoppingBag, type LucideIcon } from "lucide-react";

export type NavItem = {
  href: string;
  label: string;
  /** A shorter label for the phone tab bar, where six tabs share the width. */
  short?: string;
  icon: LucideIcon;
  /** Shown when the user holds any one of these. Empty: everyone. */
  anyOf: string[];
};

/** Sidebar order. Dashboard is the landing page. Only V1 screens (see docs/PRD.md section 6). */
export const NAV_GROUPS: { id: string; label: string; items: NavItem[] }[] = [
  {
    id: "menu",
    label: "Menu",
    items: [
      { href: "/dashboard", label: "Dashboard", short: "Home", icon: LayoutDashboard, anyOf: ["dashboards.read"] },
      { href: "/mis", label: "MIS", icon: ChartNoAxesColumn, anyOf: ["dashboards.read"] },
      { href: "/orders", label: "Orders", icon: ShoppingBag, anyOf: ["sales.read"] },
      { href: "/accounting", label: "Accounting", short: "Books", icon: BookOpenCheck, anyOf: ["finance.read"] },
      { href: "/transactions", label: "Transactions", short: "Ledger", icon: ReceiptText, anyOf: ["finance.read"] },
      { href: "/connections", label: "Connections", short: "Sources", icon: Plug, anyOf: ["sources.read"] },
    ],
  },
];

export const canSee = (item: NavItem, permissions: Set<string>) =>
  item.anyOf.length === 0 || item.anyOf.some((p) => permissions.has(p));

export function visibleGroups(permissions: Set<string>) {
  return NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => canSee(i, permissions)) })).filter(
    (g) => g.items.length > 0,
  );
}

/** The first page the user may open, or null when their role has none. */
export const landingHref = (permissions: Set<string>) => visibleGroups(permissions)[0]?.items[0]?.href ?? null;
