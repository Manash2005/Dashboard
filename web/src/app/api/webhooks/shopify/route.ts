import { verifyWebhookHmac } from "@/lib/server/shopify";

export const dynamic = "force-dynamic";

const TOPICS = new Set(["app/uninstalled", "customers/data_request", "customers/redact", "shop/redact"]);

/**
 * Shopify webhooks: app/uninstalled and the three privacy topics every App Store app must handle.
 * The signature is checked here (fast reject) and again in the database (public.shopify_webhook),
 * which holds its own copy of the client secret in Vault and does the work.
 */
export async function POST(req: Request) {
  const raw = await req.text(); // the exact bytes Shopify signed
  const hmac = req.headers.get("x-shopify-hmac-sha256");
  const topic = req.headers.get("x-shopify-topic") ?? "";
  const shop = req.headers.get("x-shopify-shop-domain") ?? "";
  const secret = process.env.SHOPIFY_CLIENT_SECRET;
  if (!secret || !verifyWebhookHmac(raw, hmac, secret)) return new Response("unauthorized", { status: 401 });
  if (!TOPICS.has(topic)) return new Response("ignored", { status: 200 });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const res = await fetch(`${url}/rest/v1/rpc/shopify_webhook`, {
    method: "POST",
    headers: { apikey: key ?? "", "Content-Type": "application/json" },
    body: JSON.stringify({ p_topic: topic, p_shop: shop, p_body: raw, p_hmac: hmac }),
    cache: "no-store",
  });
  if (!res.ok) return new Response("retry later", { status: 500 }); // Shopify retries
  return (await res.json()) === true ? new Response("ok", { status: 200 }) : new Response("unauthorized", { status: 401 });
}
