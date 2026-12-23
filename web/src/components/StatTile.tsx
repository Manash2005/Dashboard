"use client";

import { motion } from "motion/react";
import { money, moneyShort, monthLabel, percent } from "@/lib/format";
import type { Tile } from "@/lib/overview";
import { cardV, CornerLink, E_OUT } from "./kit";

type Unit = "money" | "percent" | "ratio" | "count";
export const TILE_META: Record<string, { label: string; unit: Unit; higherIsBetter: boolean }> = {
  revenue: { label: "Revenue", unit: "money", higherIsBetter: true },
  expenses_total: { label: "Expenses", unit: "money", higherIsBetter: false },
  net_cash_flow: { label: "Net cash flow", unit: "money", higherIsBetter: true },
  net_profit: { label: "Net profit", unit: "money", higherIsBetter: true },
  net_revenue: { label: "Net revenue", unit: "money", higherIsBetter: true },
  gross_profit: { label: "Gross profit", unit: "money", higherIsBetter: true },
  cm1: { label: "CM1", unit: "money", higherIsBetter: true },
  cm2: { label: "CM2 (after marketing)", unit: "money", higherIsBetter: true },
  ebitda: { label: "EBITDA", unit: "money", higherIsBetter: true },
  gross_margin: { label: "Gross margin", unit: "percent", higherIsBetter: true },
  cm1_margin: { label: "CM1 margin", unit: "percent", higherIsBetter: true },
  ebitda_margin: { label: "EBITDA margin", unit: "percent", higherIsBetter: true },
  orders: { label: "Orders", unit: "count", higherIsBetter: true },
  aov: { label: "Average order value", unit: "money", higherIsBetter: true },
  cm1_per_order: { label: "CM1 per order", unit: "money", higherIsBetter: true },
  monthly_burn: { label: "Monthly burn", unit: "money", higherIsBetter: false },
  roas: { label: "Return on ad spend", unit: "ratio", higherIsBetter: true },
  cac_blended: { label: "Blended CAC", unit: "money", higherIsBetter: false },
  abandoned_checkout_value: { label: "Abandoned checkouts", unit: "money", higherIsBetter: false },
  recovery_rate: { label: "Checkout recovery", unit: "percent", higherIsBetter: true },
  rto_rate: { label: "Return-to-origin rate", unit: "percent", higherIsBetter: false },
  shipping_cost_per_order: { label: "Shipping cost per order", unit: "money", higherIsBetter: false },
  cod_pending: { label: "COD awaiting remittance", unit: "money", higherIsBetter: false },
};

export function formatTile(key: string, v: number) {
  const unit = TILE_META[key]?.unit ?? "money";
  if (unit === "percent") return percent(v);
  if (unit === "ratio") return `${v.toFixed(2)}×`;
  if (unit === "count") return Math.round(v).toLocaleString("en-IN");
  return moneyShort(v);
}

/**
 * One figure with its change from a comparison period. Every number comes
 * from run_metric. `previous` is null when there is no comparison, and a
 * comparison with no data says so instead of showing a rise "from ₹0".
 */
export function StatTile({ tile, previousMonth, compareLabel, hero, href, area, label, emptyCompare }: {
  tile: Tile;
  /** Month the change is measured from (Dashboard). */
  previousMonth?: string;
  /** Name of the comparison period (Analytics), e.g. "Oct 2026". */
  compareLabel?: string;
  hero?: boolean;
  href?: string;
  /** Grid area name, when placed in a named grid. */
  area?: string;
  label?: string;
  /** The comparison period has no data at all. */
  emptyCompare?: boolean;
}) {
  const meta = TILE_META[tile.key];
  const name = label ?? meta.label;
  const show = (v: number) => formatTile(tile.key, v);
  const since = compareLabel ?? (previousMonth ? monthLabel(previousMonth, "short") : "");
  const prev = tile.previous;
  const up = prev !== null && tile.value > prev;
  const flat = prev !== null && tile.value === prev;
  const good = up === meta.higherIsBetter;
  const negative = meta.unit === "money" && tile.value < 0;
  return (
    <motion.article
      variants={cardV}
      whileHover={{ y: -4, transition: { duration: 0.45, ease: E_OUT } }}
      style={area ? { gridArea: area } : undefined}
      className={`${hero ? "hero" : "card"} flex min-h-[150px] flex-col xl:min-h-[164px]`}
    >
      <div className="relative z-[1] flex items-start justify-between gap-2.5">
        <h2 className="text-[14.5px] font-medium tracking-[-0.015em] sm:text-[16.5px]">{name}</h2>
        {href && <CornerLink href={href} label={`Open ${name}`} onDark={hero} />}
      </div>
      <p className={`figure relative z-[1] mt-auto mb-2 pt-3 text-[28px] sm:text-[40px] 2xl:text-[44px] ${negative && !hero ? "text-loss" : ""}`}
        title={meta.unit === "money" ? money(tile.value) : undefined}>
        {show(tile.value)}
      </p>
      {prev !== null && (
        <p className={`relative z-[1] flex flex-wrap items-center gap-1.5 text-[12px] sm:text-[13px] ${hero ? "text-[#b9e6cb]" : "text-fg2"}`}>
          {emptyCompare ? (
            <>No data for {since}</>
          ) : (
            <>
              {!flat && (
                <span className={`inline-flex items-center rounded-[5px] px-1 text-[10.5px] leading-4 font-semibold shadow-[inset_0_0_0_1px_currentColor] ${hero ? "" : good ? "text-gain" : "text-loss"}`}>
                  {up ? "▲ Up" : "▼ Down"}
                </span>
              )}
              {flat ? "No change from" : "from"} {show(prev)} in {since}
            </>
          )}
        </p>
      )}
    </motion.article>
  );
}
