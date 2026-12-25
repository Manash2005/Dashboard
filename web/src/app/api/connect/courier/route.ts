import { cleanKey, courierOf, looksLikeKey } from "@/lib/couriers";
import { checkKey } from "@/lib/server/couriers";
import { OAuthError, bearerOf, errorResponse, rpcAsUser } from "@/lib/server/shopify";

export const dynamic = "force-dynamic";

/**
 * Connect Velocity or Shadowfax. Body: { workspaceId, courier, key } with the signed-in founder's token.
 * The key is tried with the courier first, so a wrong one shows up now rather than as a failed sync.
 * It is then kept in Supabase Vault, and the first sync is queued; the browser never sees it again.
 */
export async function POST(req: Request) {
  try {
    const bearer = bearerOf(req);
    const body = (await req.json().catch(() => null)) as { workspaceId?: unknown; courier?: unknown; key?: unknown } | null;
    const courier = courierOf(body?.courier);
    if (!courier) throw new OAuthError(400, "Choose a courier.");
    if (typeof body?.workspaceId !== "string") throw new OAuthError(400, "No workspace.");
    const key = typeof body.key === "string" ? cleanKey(body.key) : "";
    if (!looksLikeKey(key)) throw new OAuthError(400, `That does not look like a ${courier.name} ${courier.keyName}. Copy it again.`);

    const { authScheme, shipments } = await checkKey(courier, key);
    const sourceId = await rpcAsUser<string>("courier_connect_key",
      { p_workspace_id: body.workspaceId, p_courier: courier.kind, p_key: key, p_auth_scheme: authScheme }, bearer);
    return Response.json({ sourceId, shipments });
  } catch (e) {
    return errorResponse(e);
  }
}
