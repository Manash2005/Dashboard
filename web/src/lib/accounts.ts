// The fixed account structure for costs: group -> option -> the founder's own
// sub-categories. The database holds the same keys (categories.system_key, see
// supabase/migrations/20261222000100_mis_accounting.sql) and adds the figures up
// by option there; this file only names them for the screens.
import type { Category } from "./ledger";

export type MisSection = "cm1" | "cm2" | "ebitda" | "outside";

export type AccountOption = {
  key: string;
  label: string;
  /** What belongs here, shown under the choice. */
  hint: string;
  /** Sub-category examples for the "+ New sub-category" box. */
  example: string;
  /** Money in (capital put in); everything else is money out. */
  moneyIn?: boolean;
};

export type AccountGroup = {
  key: string;
  label: string;
  /** The founder's own words for it, shown small beside the standard name. */
  plain: string;
  section: MisSection;
  /** Where the line lands, in a sentence. */
  lands: string;
  options: AccountOption[];
};

export const ACCOUNT_GROUPS: AccountGroup[] = [
  {
    key: "g_selling", label: "Fulfilment & Selling Expenses", plain: "Cost of getting each order out", section: "cm1",
    lands: "MIS, above Contribution Margin 1 (CM1)",
    options: [
      { key: "sell_shipping", label: "Shipping", hint: "Shipping paid by hand, e.g. Porter or Rapido. Connected couriers add their own charges; put their wallet recharges under Money movement.", example: "e.g. Porter delivery" },
      { key: "sell_payment_fees", label: "Payment & platform fees", hint: "Gateway, marketplace and Shopify transaction fees.", example: "e.g. Amazon closing fee" },
      { key: "sell_packaging", label: "Packaging", hint: "Boxes, tape, inserts and other packing material.", example: "e.g. Gift wrap" },
    ],
  },
  {
    key: "g_marketing", label: "Marketing & Customer Acquisition", plain: "Cost of winning customers", section: "cm2",
    lands: "MIS, above Contribution Margin 2 (CM2)",
    options: [
      { key: "mkt_ads", label: "Ads & content", hint: "Ad spend, creatives, photoshoots, gifting and samples.", example: "e.g. Reels editing" },
      { key: "mkt_partner", label: "Partner commission", hint: "Influencers, affiliates, astrologers and other referral partners.", example: "e.g. Astrologer commission" },
      { key: "mkt_offline_events", label: "Offline events", hint: "Stalls and exhibitions: rent, travel, stay, food, helpers. Name the event to see its cost per event.", example: "e.g. Electricity at stall" },
    ],
  },
  {
    key: "g_opex", label: "Operating Expenses", plain: "Cost of running the company", section: "ebitda",
    lands: "MIS, above EBITDA",
    options: [
      { key: "opx_team", label: "Team", hint: "Salaries, interns, freelancers and founder salary.", example: "e.g. Packing helper" },
      { key: "opx_software", label: "Software & tools", hint: "Shopify plan, apps, domain and hosting.", example: "e.g. Canva" },
      { key: "opx_compliance", label: "Compliance & professional", hint: "CA, legal, trademark, ROC filings, bank charges, insurance.", example: "e.g. GST filing fee" },
      { key: "opx_office", label: "Office & admin", hint: "Rent, phone, internet, stationery, business travel, sourcing trips.", example: "e.g. Courier to CA" },
    ],
  },
  {
    key: "g_stock", label: "Stock purchase", plain: "Buying goods to sell", section: "outside",
    lands: "Not in the MIS now: it reaches the MIS as cost of goods when the stock is sold",
    options: [
      { key: "stock_purchase", label: "Stock purchase", hint: "A supplier invoice for goods you resell.", example: "e.g. Raw material" },
    ],
  },
  {
    key: "g_assets", label: "Assets", plain: "Things the company keeps", section: "outside",
    lands: "Not in the MIS: an asset, shown under Accounting",
    options: [
      { key: "asset_purchase", label: "Assets", hint: "Laptops, machines, furniture, display stands kept for more than a year.", example: "e.g. Display stand" },
    ],
  },
  {
    key: "g_money", label: "Money movement", plain: "Money in and out that is not a cost", section: "outside",
    lands: "Not in the MIS: shown under Accounting as other money out",
    options: [
      { key: "mm_gst_paid", label: "GST paid", hint: "GST paid to the government.", example: "e.g. GST for March" },
      { key: "mm_courier_wallet", label: "Courier wallet recharge", hint: "Money loaded into a courier's wallet (Velocity, Shadowfax). Each parcel's charge already counts as Shipping.", example: "e.g. Velocity wallet" },
      { key: "mm_drawings", label: "Owner drawings", hint: "Money the owner takes out for personal use.", example: "e.g. Personal transfer" },
      { key: "mm_loan_repayment", label: "Loan repayment", hint: "Principal and interest paid on a loan.", example: "e.g. Car loan EMI" },
      { key: "mm_income_tax", label: "Income tax", hint: "Advance tax, TDS and income tax paid.", example: "e.g. Advance tax Q3" },
      { key: "mm_capital_in", label: "Capital put in", hint: "Money the owner or investors put into the company. Money in.", example: "e.g. Founder top-up", moneyIn: true },
    ],
  },
];

export const ALL_OPTIONS = ACCOUNT_GROUPS.flatMap((g) => g.options.map((o) => ({ ...o, group: g })));
export const optionByKey = (key: string | null | undefined) => ALL_OPTIONS.find((o) => o.key === key);

/** Standard categories from before the structure, and the MIS line their costs count in. */
const OLDER_LINE: Record<string, string> = {
  outbound_shipping: "sell_shipping", rto_charges: "sell_shipping", payment_gateway_fees: "sell_payment_fees",
  packaging: "sell_packaging", ads_meta: "mkt_ads", ads_google: "mkt_ads", marketing_other: "mkt_ads",
  commissions: "mkt_partner", salaries: "opx_team", software: "opx_software", professional_fees: "opx_compliance",
  rent: "opx_office", product_purchase: "stock_purchase", inbound_freight: "stock_purchase",
  gst_paid: "mm_gst_paid", income_tax: "mm_income_tax", owner_funding: "mm_capital_in",
};
const NOT_COST = new Set(["product_sales", "shipping_charged", "other_income", "refunds", "inter_account"]);

export const CHANNEL_CHOICES = [
  { id: "common", label: "Common", hint: "Shared by every channel; not split" },
  { id: "shopify", label: "Online" },
  { id: "offline", label: "Offline" },
  { id: "b2b", label: "B2B" },
  { id: "amazon", label: "Amazon" },
] as const;
export type CostChannel = (typeof CHANNEL_CHOICES)[number]["id"];
export const channelLabel = (id: string | null | undefined) => CHANNEL_CHOICES.find((c) => c.id === id)?.label ?? "Common";

/** For each category: the option it sits under (or null), and its option category. */
export function optionIndex(categories: Category[]) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const optionCat = (c: Category | undefined): Category | null => {
    for (let x = c, depth = 0; x && depth < 12; x = x.parent_id ? byId.get(x.parent_id) : undefined, depth++) {
      if (x.system_key) return x;
    }
    return null;
  };
  return {
    /** The option or standard category this category belongs to. */
    keyOf: (id: string | null | undefined) => optionCat(id ? byId.get(id) : undefined)?.system_key ?? null,
    /** The category row of an option, by key. */
    optionCategory: (key: string) => categories.find((c) => c.system_key === key) ?? null,
    /** The founder's sub-categories under an option, nested ones included. */
    subsOf: (key: string) => {
      const opt = categories.find((c) => c.system_key === key);
      if (!opt) return [];
      return categories.filter((c) => c.id !== opt.id && !c.system_key && optionCat(c)?.id === opt.id);
    },
    byId,
  };
}

/** Where a category's costs count, in words, for "Lands in …" and the Transactions table. */
export function landsIn(key: string | null) {
  if (!key) return null;
  const opt = optionByKey(key) ?? optionByKey(OLDER_LINE[key]);
  if (opt) return { option: opt, older: !optionByKey(key) };
  if (NOT_COST.has(key)) return null;
  return { option: null, older: true }; // travel, food, misc, other variable: to confirm
}

/**
 * Categories whose costs count as "Older categories (to confirm)": older standard categories with
 * no clear home (travel, food, misc, other variable) and every sub-category under them.
 */
export function olderCategoryIds(categories: Category[]) {
  const index = optionIndex(categories);
  return categories.filter((c) => {
    const where = landsIn(index.keyOf(c.id));
    return !!where && where.older && !where.option;
  }).map((c) => c.id);
}

/** The standard keys of the new structure (groups and options), to tell them from older categories. */
export const STRUCTURE_KEYS = new Set([...ACCOUNT_GROUPS.map((g) => g.key), ...ALL_OPTIONS.map((o) => o.key)]);
