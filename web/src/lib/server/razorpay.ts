import "server-only";
import { OAuthError, appOrigin } from "@/lib/server/shopify";

/**
 * Server-only Razorpay connection pieces. Secrets never leave the server and are never logged.
 *
 * "Connect with Razorpay" (OAuth) needs Founder OS to be a Razorpay Technology Partner with an
 * OAuth application (Partner dashboard > Applications). Until those are set, the Connections page
 * offers API keys instead. Environment (Vercel and web/.env.local):
 *   RAZORPAY_CLIENT_ID       the application's client id (production client: live mode, https redirect)
 *   RAZORPAY_CLIENT_SECRET   its client secret; the sync worker needs both too, to refresh tokens
 *   RAZORPAY_OAUTH_MODE      optional: "test" while trying the development client (defaults to live)
 *   RAZORPAY_DEV_OAUTH_BASE  development only: send OAuth to a local mock instead of auth.razorpay.com
 */
export const RAZORPAY_API = "https://api.razorpay.com/v1";

export function razorpayOAuth(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.RAZORPAY_CLIENT_ID;
  const clientSecret = process.env.RAZORPAY_CLIENT_SECRET;
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function requireRazorpayOAuth() {
  const app = razorpayOAuth();
  if (!app) throw new OAuthError(503, "One-click Razorpay connections are not set up yet. Use your API keys instead.");
  return app;
}

export function razorpayAuthBase(): string {
  const mock = process.env.NODE_ENV !== "production" ? process.env.RAZORPAY_DEV_OAUTH_BASE : undefined;
  return (mock ?? "https://auth.razorpay.com").replace(/\/$/, "");
}

export const razorpayMode = () => (process.env.RAZORPAY_OAUTH_MODE === "test" ? "test" : "live");

export const razorpayRedirectUri = (req: Request) => `${appOrigin(req)}/connections/razorpay/callback`;

/** Razorpay's error description, without echoing anything we sent. */
export async function razorpayError(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: { description?: unknown } | string; error_description?: unknown };
    const d = typeof body.error === "object" ? body.error?.description : body.error_description;
    return typeof d === "string" ? d.slice(0, 200) : null;
  } catch {
    return null;
  }
}
