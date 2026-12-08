import {
  OAuthError, bearerOf, errorResponse, oauthBase, requireShop, rpcAsUser, shopifyApp, verifyQueryHmac,
} from "@/lib/server/shopify";

export const dynamic = "force-dynamic";

type TokenResponse = {
  access_token?: string;
  scope?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
};

/**
 * Step 2. The callback page posts { query } (Shopify's redirect query string) with the founder's token.
 * Checks Shopify's signature, swaps the one-time code for tokens with the client secret, and hands the
 * tokens to the database, which checks the state belongs to this founder and keeps them in Vault.
 */
export async function POST(req: Request) {
  try {
    const bearer = bearerOf(req);
    const { clientId, clientSecret } = shopifyApp();
    const body = (await req.json().catch(() => null)) as { query?: unknown } | null;
    if (typeof body?.query !== "string") throw new OAuthError(400, "Missing Shopify's reply.");
    const params = new URLSearchParams(body.query);

    const shop = requireShop(params.get("shop"));
    const code = params.get("code");
    const state = params.get("state");
    if (!code || !state) throw new OAuthError(400, "Shopify's reply is incomplete. Start again.");
    if (!verifyQueryHmac(params, clientSecret)) throw new OAuthError(401, "Shopify's reply could not be verified. Start again.");
    const ts = Number(params.get("timestamp"));
    if (Number.isFinite(ts) && Math.abs(Date.now() / 1000 - ts) > 24 * 3600) {
      throw new OAuthError(401, "Shopify's reply is too old. Start again.");
    }

    // expiring offline token: Shopify requires these for new apps; the worker refreshes it
    const res = await fetch(`${oauthBase(shop)}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, expiring: 1 }),
      cache: "no-store",
    });
    if (!res.ok) throw new OAuthError(502, `Shopify did not issue access (${res.status}). Start again.`);
    const token = (await res.json()) as TokenResponse;
    if (!token.access_token) throw new OAuthError(502, "Shopify did not issue access. Start again.");

    const now = Date.now();
    const credentials = {
      access_token: token.access_token,
      scope: token.scope ?? null,
      expires_at: token.expires_in ? new Date(now + token.expires_in * 1000).toISOString() : null,
      refresh_token: token.refresh_token ?? null,
      refresh_token_expires_at: token.refresh_token_expires_in
        ? new Date(now + token.refresh_token_expires_in * 1000).toISOString() : null,
    };
    const sourceId = await rpcAsUser<string>("shopify_connect_finish",
      { p_state: state, p_shop: shop, p_credentials: credentials }, bearer);
    // the first sync starts at the worker's next poll, even when an existing source was adopted;
    // the connection itself has succeeded either way
    await rpcAsUser("source_request_sync", { p_source_id: sourceId }, bearer).catch(() => undefined);
    return Response.json({ sourceId, shop });
  } catch (e) {
    return errorResponse(e);
  }
}
