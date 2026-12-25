import "server-only";
import type { Courier } from "@/lib/couriers";
import { OAuthError } from "@/lib/server/shopify";

/**
 * Checks a pasted key with the courier before it is saved, with one read-only call.
 *
 * Environment (development only, ignored in production):
 *   COURIER_DEV_API_BASE   send the check to a local mock: <base>/velocity/..., <base>/shadowfax/...
 */
const HOSTS = { velocity: "https://shazam.velocity.in", shadowfax: "https://dale.shadowfax.in" };

function apiBase(kind: Courier["kind"]): string {
  const mock = process.env.NODE_ENV !== "production" ? process.env.COURIER_DEV_API_BASE : undefined;
  return mock ? `${mock.replace(/\/$/, "")}/${kind}` : HOSTS[kind];
}

export type KeyCheck = { authScheme: "bearer" | "raw" | null; shipments: number | null };

async function post(courier: Courier, path: string, authorization: string, body: unknown): Promise<Response> {
  try {
    return await fetch(`${apiBase(courier.kind)}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: authorization },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "error", // the key must never follow a redirect to another host
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new OAuthError(502, `${courier.name} could not be reached to check the ${courier.keyName}. Try again in a minute.`);
  }
}

const refused = (res: Response) => res.status === 401 || res.status === 403;

export async function checkKey(courier: Courier, key: string): Promise<KeyCheck> {
  const wrong = new OAuthError(400, courier.kind === "shadowfax"
    ? "Shadowfax did not accept this token. Copy the production token from Resources in Shadowfax 360 and try again."
    : "Velocity did not accept this key. Generate a new one and paste it here.");
  const down = (res: Response) => new OAuthError(502,
    `${courier.name} could not check the ${courier.keyName} just now (${res.status}). Try again in a minute.`);

  if (courier.kind === "shadowfax") {
    // AWBs that are not the account's are left out of the answer, so this returns an empty list
    const res = await post(courier, "/api/v4/clients/bulk_track/", `Token ${key}`, { awb_numbers: ["SF0000000000"] });
    if (refused(res)) throw wrong;
    if (!res.ok) throw down(res);
    return { authScheme: null, shipments: null };
  }

  // Velocity's docs ask for "Bearer <key>", but some of their samples send the bare key: accept either
  const list = { page: 1, per_page: 1 };
  let authScheme: KeyCheck["authScheme"] = "bearer";
  let res = await post(courier, "/custom/api/v1/shipments", `Bearer ${key}`, list);
  if (refused(res)) {
    authScheme = "raw";
    res = await post(courier, "/custom/api/v1/shipments", key, list);
  }
  if (refused(res)) throw wrong;
  if (!res.ok) throw down(res);
  const body = (await res.json().catch(() => null)) as { data?: unknown; meta?: { total?: unknown } } | null;
  if (!Array.isArray(body?.data)) throw down(res);
  const total = body.meta?.total;
  return { authScheme, shipments: typeof total === "number" ? total : null };
}
