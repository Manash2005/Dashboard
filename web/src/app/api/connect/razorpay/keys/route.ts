import { OAuthError, bearerOf, errorResponse, rpcAsUser } from "@/lib/server/shopify";
import { RAZORPAY_API } from "@/lib/server/razorpay";

export const dynamic = "force-dynamic";

const KEY_ID = /^rzp_(live|test)_[A-Za-z0-9]{6,40}$/;
const KEY_SECRET = /^[A-Za-z0-9]{10,80}$/;

/**
 * Connect Razorpay with API keys. Body: { workspaceId, keyId, keySecret } with the founder's token.
 * The keys are tried against Razorpay first (one read of settlements), so a typo shows up now rather
 * than as a failed sync later. They are then kept in Supabase Vault; the browser never sees them again.
 */
export async function POST(req: Request) {
  try {
    const bearer = bearerOf(req);
    const body = (await req.json().catch(() => null)) as { workspaceId?: unknown; keyId?: unknown; keySecret?: unknown } | null;
    const keyId = typeof body?.keyId === "string" ? body.keyId.trim() : "";
    const keySecret = typeof body?.keySecret === "string" ? body.keySecret.trim() : "";
    if (typeof body?.workspaceId !== "string") throw new OAuthError(400, "No workspace.");
    if (!KEY_ID.test(keyId)) throw new OAuthError(400, "The Key ID starts with rzp_live_ (or rzp_test_ for test mode).");
    if (!KEY_SECRET.test(keySecret)) throw new OAuthError(400, "That does not look like a Razorpay Key Secret. Copy it again.");

    const res = await fetch(`${RAZORPAY_API}/settlements?count=1`, {
      headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}` },
      cache: "no-store",
    });
    if (res.status === 401) throw new OAuthError(400, "Razorpay did not accept these keys. Check both and try again.");
    if (!res.ok) throw new OAuthError(502, `Razorpay could not be reached to check the keys (${res.status}). Try again.`);

    const sourceId = await rpcAsUser<string>("razorpay_connect_keys",
      { p_workspace_id: body.workspaceId, p_key_id: keyId, p_key_secret: keySecret }, bearer);
    await rpcAsUser("source_request_sync", { p_source_id: sourceId }, bearer).catch(() => undefined);
    return Response.json({ sourceId, mode: keyId.startsWith("rzp_test_") ? "test" : "live" });
  } catch (e) {
    return errorResponse(e);
  }
}
