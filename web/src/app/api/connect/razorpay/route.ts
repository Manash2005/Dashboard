import { OAuthError, bearerOf, errorResponse, rpcAsUser } from "@/lib/server/shopify";

export const dynamic = "force-dynamic";

/** Razorpay's API, or (development only) a local stand-in for testing without real keys. */
function apiBase(): string {
  const mock = process.env.NODE_ENV !== "production" ? process.env.RAZORPAY_DEV_API_BASE : undefined;
  return (mock ?? "https://api.razorpay.com").replace(/\/$/, "");
}

/**
 * "Connect Razorpay". Body: { workspaceId, keyId, keySecret } with the signed-in founder's token.
 * Checks the keys with Razorpay (one settlements read, the same call the sync makes), then saves
 * them in Vault through public.razorpay_connect. The keys are never logged or sent back.
 */
export async function POST(req: Request) {
  try {
    const bearer = bearerOf(req);
    const body = (await req.json().catch(() => null)) as { workspaceId?: unknown; keyId?: unknown; keySecret?: unknown } | null;
    const keyId = typeof body?.keyId === "string" ? body.keyId.trim() : "";
    const keySecret = typeof body?.keySecret === "string" ? body.keySecret.trim() : "";
    if (typeof body?.workspaceId !== "string") throw new OAuthError(400, "No workspace.");
    if (!/^rzp_(live|test)_[A-Za-z0-9]{6,40}$/.test(keyId)) {
      throw new OAuthError(400, "That is not a Razorpay Key ID. It starts with rzp_live_ or rzp_test_.");
    }
    if (!keySecret || keySecret.length > 200 || /[:\s]/.test(keySecret)) {
      throw new OAuthError(400, "Enter the Key Secret shown when you generated the key.");
    }

    let res: Response;
    try {
      res = await fetch(`${apiBase()}/v1/settlements?count=1`, {
        headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}` },
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new OAuthError(502, "Could not reach Razorpay to check the keys. Try again in a minute.");
    }
    if (res.status === 401) {
      throw new OAuthError(400, "Razorpay did not accept this Key ID and Key Secret. Check both and try again.");
    }
    if (!res.ok) {
      throw new OAuthError(502, `Razorpay answered with an error (${res.status}) while checking the keys. Try again.`);
    }

    const sourceId = await rpcAsUser<string>("razorpay_connect", {
      p_workspace_id: body.workspaceId, p_key_id: keyId, p_key_secret: keySecret,
    }, bearer);
    return Response.json({ sourceId, mode: keyId.startsWith("rzp_live_") ? "live" : "test" });
  } catch (e) {
    return errorResponse(e);
  }
}
