import { ChartNoAxesColumn, LayoutDashboard, Plug, ReceiptText, type LucideIcon } from "lucide-react";

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown when the user holds any one of these. Empty: everyone. */
  anyOf: string[];
};

/** Sidebar order. Analytics is the landing page. Only V1 screens (see docs/PRD.md section 6). */
export const NAV_GROUPS: { id: string; label: string; items: NavItem[] }[] = [
  {
    id: "menu",
    label: "Menu",
    items: [
      { href: "/analytics", label: "Analytics", icon: ChartNoAxesColumn, anyOf: ["dashboards.read"] },
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, anyOf: ["dashboards.read"] },
      { href: "/transactions", label: "Transactions", icon: ReceiptText, anyOf: ["finance.read"] },
      { href: "/connections", label: "Connections", icon: Plug, anyOf: ["sources.read"] },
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
