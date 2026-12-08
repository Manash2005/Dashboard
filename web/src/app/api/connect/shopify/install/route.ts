import { OAuthError, appOrigin, errorResponse, requireShop, shopifyApp, verifyQueryHmac } from "@/lib/server/shopify";

export const dynamic = "force-dynamic";

/**
 * The app's "App URL" in Shopify. When a merchant installs or opens Founder OS from Shopify (the App
 * Store or their admin), Shopify sends them here with a signed ?shop=...&hmac=... . After checking the
 * signature we open the Connections page, which signs them in if needed and starts the approval
 * for that store, with nothing to type.
 */
export async function GET(req: Request) {
  try {
    const { clientSecret } = shopifyApp();
    const params = new URL(req.url).searchParams;
    const shop = requireShop(params.get("shop"));
    if (!verifyQueryHmac(params, clientSecret)) throw new OAuthError(401, "This link could not be verified.");
    return Response.redirect(`${appOrigin(req)}/connections?install=${encodeURIComponent(shop)}`, 302);
  } catch (e) {
    return errorResponse(e);
  }
}
