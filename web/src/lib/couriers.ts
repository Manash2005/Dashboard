/** Couriers a founder connects by pasting one key. Safe in the browser (no secrets). */

export type CourierKind = "velocity" | "shadowfax";

export type Courier = {
  kind: CourierKind;
  name: string;
  /** what the card says it brings in */
  about: string;
  /** what the courier calls the thing to paste */
  keyName: string;
  /** opens the page the key is on (or as close as the courier allows) */
  keyUrl: string;
  steps: string[];
  /** said once connected, when the courier's API leaves something out */
  limits?: string;
  /** the API has no COD payment dates: offer the courier's remittance report as an upload */
  remittanceReport?: boolean;
};

export const COURIERS: Courier[] = [
  {
    kind: "velocity",
    name: "Velocity",
    about: "Every shipment with its delivery and RTO status, shipping charges and COD remittance.",
    keyName: "API key",
    keyUrl: "https://dashboard.velocity.in/shipping/settings/api-keys",
    steps: ["Select Generate API Key, name it Founder OS and pick the longest expiry (365 days).", "Copy the key. Velocity shows it only once."],
  },
  {
    kind: "shadowfax",
    name: "Shadowfax",
    about: "Delivery and RTO status and COD amounts for the parcels your store ships with Shadowfax.",
    keyName: "API token",
    keyUrl: "https://shadowfax360.in",
    steps: ["Sign in to Shadowfax 360 and open Resources or Integrations.", "Copy the production token, not the staging one. If there is none yet, generate it."],
    limits: "Shadowfax does not share shipping charges this way, so those stay empty.",
    remittanceReport: true,
  },
];

export const courierOf = (kind: unknown): Courier | null => COURIERS.find((c) => c.kind === kind) ?? null;

/** What was pasted, as the bare key: people copy "Bearer xyz", "Token xyz", quotes and line breaks too. */
export function cleanKey(input: string): string {
  return input.trim().replace(/^authorization\s*:\s*/i, "").replace(/^(bearer|token)\s+/i, "").replace(/^["'`]+|["'`]+$/g, "").trim();
}

export const looksLikeKey = (key: string) => /^[\x21-\x7e]{8,4096}$/.test(key);
