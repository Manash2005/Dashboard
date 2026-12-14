import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isShop } from "@/lib/shopify";

/**
 * Server-only Shopify OAuth pieces. The client secret never leaves the server and is never logged.
 *
 * Environment (web/.env.local, set once by the Founder OS team, not by each founder):
 *   SHOPIFY_CLIENT_ID       the app's client id (Shopify Dev Dashboard)
 *   SHOPIFY_CLIENT_SECRET   the app's client secret
 *   APP_URL                 optional, e.g. https://app.founderos.in; otherwise the request's origin
 *   SHOPIFY_DEV_OAUTH_BASE  development only: send OAuth to a local mock instead of Shopify
 */
export class OAuthError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function shopifyApp() {
  const clientId = process.env.SHOPIFY_CLIENT_ID;
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new OAuthError(503, "Shopify connections are not set up on this server yet (missing the app's client id or secret).");
  }
  return { clientId, clientSecret };
}

/** Where Shopify's OAuth endpoints live for a store. A local mock only outside production. */
export function oauthBase(shop: string): string {
  const mock = process.env.NODE_ENV !== "production" ? process.env.SHOPIFY_DEV_OAUTH_BASE : undefined;
  return mock ? `${mock.replace(/\/$/, "")}/${shop}` : `https://${shop}`;
}

/**
 * The app's public origin. Set APP_URL in production. Otherwise it comes from the Host the browser
 * used (Next.js reports its own bind address in req.url, e.g. localhost behind a LAN address or a
 * proxy). A forged Host only breaks the flow: Shopify accepts only the redirect URLs the app lists.
 */
export function appOrigin(req: Request): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  if (process.env.NODE_ENV === "production") {
    throw new OAuthError(503, "Shopify connections are not set up on this server yet (APP_URL is missing).");
  }
  const url = new URL(req.url);
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host).split(",")[0].trim();
  const proto = (req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "")).split(",")[0].trim();
  return /^[a-z0-9.\-]+(:\d+)?$/i.test(host) && /^https?$/.test(proto) ? `${proto}://${host}` : url.origin;
}

export const redirectUri = (req: Request) => `${appOrigin(req)}/connections/shopify/callback`;

function sameHex(a: string, b: string) {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Shopify signs OAuth redirects and app launches: drop `hmac` (and legacy `signature`), sort the
 * rest by name, join as name=value with &, HMAC-SHA256 with the client secret, hex. Shopify's own
 * libraries differ on whether values are percent-encoded in that message, so both forms are
 * checked; either still requires the secret.
 */
export function verifyQueryHmac(params: URLSearchParams, secret: string): boolean {
  const given = params.get("hmac");
  if (!given || !/^[0-9a-f]{64}$/i.test(given)) return false;
  const entries = [...params.entries()]
    .filter(([k]) => k !== "hmac" && k !== "signature")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const raw = entries.map(([k, v]) => `${k}=${v}`).join("&");
  const encoded = new URLSearchParams(entries).toString();
  const sign = (m: string) => createHmac("sha256", secret).update(m, "utf8").digest("hex");
  const want = given.toLowerCase();
  return sameHex(sign(raw), want) || sameHex(sign(encoded), want);
}

/** Webhooks: base64 HMAC-SHA256 of the raw body. */
export function verifyWebhookHmac(rawBody: string, header: string | null, secret: string): boolean {
  if (!header) return false;
  const want = createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
  return sameHex(want, header.trim());
}

export function requireShop(value: string | null): string {
  const shop = (value ?? "").toLowerCase();
  if (!isShop(shop)) throw new OAuthError(400, "That is not a Shopify store address.");
  return shop;
}

/** Calls a Supabase RPC as the signed-in user (their JWT), so row-level checks apply to them. */
export async function rpcAsUser<T>(name: string, args: Record<string, unknown>, bearer: string | null): Promise<T> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new OAuthError(500, "Supabase is not configured.");
  const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json" };
  if (bearer) headers.Authorization = bearer;
  const res = await fetch(`${url}/rest/v1/rpc/${name}`, { method: "POST", headers, body: JSON.stringify(args), cache: "no-store" });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const status = res.status === 401 || res.status === 403 ? 403 : 400;
    throw new OAuthError(status, (body && typeof body.message === "string" && body.message) || `Request failed (${res.status}).`);
  }
  return body as T;
}

export function bearerOf(req: Request): string {
  const auth = req.headers.get("authorization");
  if (!auth || !/^Bearer\s+\S+$/.test(auth)) throw new OAuthError(401, "Sign in first.");
  return auth;
}

export function errorResponse(e: unknown): Response {
  if (e instanceof OAuthError) return Response.json({ error: e.message }, { status: e.status });
  console.error("shopify connect failed:", e instanceof Error ? e.name : "unknown error");
  return Response.json({ error: "Something went wrong while connecting. Try again." }, { status: 500 });
}
