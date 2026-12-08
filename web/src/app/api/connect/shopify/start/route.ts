import { SHOPIFY_SCOPES, normalizeShop } from "@/lib/shopify";
import { OAuthError, bearerOf, errorResponse, oauthBase, redirectUri, rpcAsUser, shopifyApp } from "@/lib/server/shopify";

export const dynamic = "force-dynamic";

/**
 * Step 1 of "Connect Shopify". Body: { workspaceId, shop } with the signed-in founder's token.
 * Returns { url }: Shopify's approval screen for that store.
 */
export async function POST(req: Request) {
  try {
    const bearer = bearerOf(req);
    const { clientId } = shopifyApp();
    const body = (await req.json().catch(() => null)) as { workspaceId?: unknown; shop?: unknown } | null;
    const shop = typeof body?.shop === "string" ? normalizeShop(body.shop) : null;
    if (!shop) throw new OAuthError(400, "Enter your store name, for example yourstore or yourstore.myshopify.com.");
    if (typeof body?.workspaceId !== "string") throw new OAuthError(400, "No workspace.");

    // the database checks the founder's permission and returns a one-time state
    const state = await rpcAsUser<string>("shopify_connect_start", { p_workspace_id: body.workspaceId, p_shop: shop }, bearer);

    const url = new URL(`${oauthBase(shop)}/admin/oauth/authorize`);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("scope", SHOPIFY_SCOPES.join(","));
    url.searchParams.set("redirect_uri", redirectUri(req));
    url.searchParams.set("state", state);
    return Response.json({ url: url.toString(), shop });
  } catch (e) {
    return errorResponse(e);
  }
}
