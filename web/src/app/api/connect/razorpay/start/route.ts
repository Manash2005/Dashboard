import { bearerOf, errorResponse, rpcAsUser, OAuthError } from "@/lib/server/shopify";
import { razorpayAuthBase, razorpayOAuth, razorpayRedirectUri, requireRazorpayOAuth } from "@/lib/server/razorpay";

export const dynamic = "force-dynamic";

/** Whether one-click (OAuth) connecting is available on this server. */
export async function GET() {
  return Response.json({ oauth: razorpayOAuth() !== null });
}

/**
 * Step 1 of "Connect with Razorpay". Body: { workspaceId } with the signed-in founder's token.
 * Returns { url }: Razorpay's own sign-in and approval screen (read-only access).
 */
export async function POST(req: Request) {
  try {
    const bearer = bearerOf(req);
    const { clientId } = requireRazorpayOAuth();
    const body = (await req.json().catch(() => null)) as { workspaceId?: unknown } | null;
    if (typeof body?.workspaceId !== "string") throw new OAuthError(400, "No workspace.");
    const state = await rpcAsUser<string>("razorpay_connect_start", { p_workspace_id: body.workspaceId }, bearer);

    const url = new URL(`${razorpayAuthBase()}/authorize`);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", razorpayRedirectUri(req));
    url.searchParams.append("scope[]", "read_only");
    url.searchParams.set("state", state);
    return Response.json({ url: url.toString() });
  } catch (e) {
    return errorResponse(e);
  }
}
