import { OAuthError, bearerOf, errorResponse, rpcAsUser } from "@/lib/server/shopify";
import {
  razorpayAuthBase, razorpayError, razorpayMode, razorpayRedirectUri, requireRazorpayOAuth,
} from "@/lib/server/razorpay";

export const dynamic = "force-dynamic";

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  public_token?: string;
  razorpay_account_id?: string;
  token_type?: string;
};

/**
 * Step 2. The callback page posts { query } (Razorpay's redirect query string) with the founder's
 * token. Swaps the one-time code for tokens with the client secret, then the database checks that
 * the state belongs to this founder (single use, 15 minutes) and keeps the tokens in Vault.
 */
export async function POST(req: Request) {
  try {
    const bearer = bearerOf(req);
    const { clientId, clientSecret } = requireRazorpayOAuth();
    const body = (await req.json().catch(() => null)) as { query?: unknown } | null;
    if (typeof body?.query !== "string") throw new OAuthError(400, "Missing Razorpay's reply.");
    const params = new URLSearchParams(body.query);
    const denied = params.get("error");
    if (denied) {
      throw new OAuthError(400, denied === "access_denied"
        ? "Access was not approved on Razorpay, so nothing was connected."
        : "Razorpay did not approve the connection. If your account is new, finish Razorpay's activation first.");
    }
    const code = params.get("code");
    const state = params.get("state");
    if (!code || !state) throw new OAuthError(400, "Razorpay's reply is incomplete. Start again.");

    const mode = razorpayMode();
    const res = await fetch(`${razorpayAuthBase()}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: clientId, client_secret: clientSecret, grant_type: "authorization_code",
        redirect_uri: razorpayRedirectUri(req), code, mode,
      }),
      cache: "no-store",
    });
    if (!res.ok) {
      const why = await razorpayError(res);
      throw new OAuthError(502, `Razorpay did not issue access${why ? ` (${why})` : ""}. Start again.`);
    }
    const token = (await res.json()) as TokenResponse;
    if (!token.access_token) throw new OAuthError(502, "Razorpay did not issue access. Start again.");

    const credentials = {
      access_token: token.access_token,
      refresh_token: token.refresh_token ?? null,
      expires_at: token.expires_in ? new Date(Date.now() + token.expires_in * 1000).toISOString() : null,
      public_token: token.public_token ?? null,
      razorpay_account_id: token.razorpay_account_id ?? null,
      scope: "read_only",
      mode,
    };
    const sourceId = await rpcAsUser<string>("razorpay_connect_finish", { p_state: state, p_credentials: credentials }, bearer);
    await rpcAsUser("source_request_sync", { p_source_id: sourceId }, bearer).catch(() => undefined);
    return Response.json({ sourceId });
  } catch (e) {
    return errorResponse(e);
  }
}
