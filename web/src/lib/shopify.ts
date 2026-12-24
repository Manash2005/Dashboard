/** Shopify connection helpers that are safe in the browser (no secrets). */

/** Read access only. read_all_orders lifts Shopify's 60-day limit; read_customers is needed for the
 * orders query (only the customer id is read, then hashed); products/inventory give unit cost;
 * read_reports allows the store's own analytics (sessions, for conversion rate). */
export const SHOPIFY_SCOPES = [
  "read_orders", "read_all_orders", "read_customers", "read_products", "read_inventory", "read_reports",
];

const SHOP = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/**
 * What a founder types, as Shopify's store address:
 *   "acme" | "acme.myshopify.com" | "https://acme.myshopify.com/admin" | "admin.shopify.com/store/acme"
 * -> "acme.myshopify.com", or null when it cannot be a Shopify store.
 */
export function normalizeShop(input: string): string | null {
  let s = input.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^[a-z]+:\/\//, "");
  const admin = s.match(/^admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]*)/);
  if (admin) return `${admin[1]}.myshopify.com`;
  s = s.split(/[/?#]/)[0];
  if (/^[a-z0-9][a-z0-9-]*$/.test(s)) s = `${s}.myshopify.com`;
  return SHOP.test(s) ? s : null;
}

export const isShop = (s: string) => SHOP.test(s);
