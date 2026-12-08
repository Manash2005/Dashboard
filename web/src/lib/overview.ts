// Small helpers over run_metric for the Dashboard. Every number comes from a
// metric definition run in the database; nothing is totalled here.
import { addMonths, monthEnd } from "./format";
import { supabase } from "./supabase";

export type Tile = { key: string; value: number; previous: number | null };

export async function rows(ws: string, key: string, month: string) {
  const { data, error } = await supabase().rpc("run_metric", {
    p_workspace_id: ws, p_key: key, p_from: month, p_to: monthEnd(month),
  });
  if (error) throw new Error(error.message);
  return data as Record<string, unknown>[];
}

export const metric = async (ws: string, key: string, month: string) => Number((await rows(ws, key, month))[0]?.value ?? 0);

export async function monthly(ws: string, key: string, first: string, last: string) {
  const { data, error } = await supabase().rpc("run_metric_monthly", {
    p_workspace_id: ws, p_key: key, p_first_month: first, p_last_month: last,
  });
  if (error) throw new Error(error.message);
  return (data as { month: string; value: number }[]).map((r) => ({ month: r.month, value: Number(r.value) }));
}

export const tiles = (ws: string, keys: string[], month: string) =>
  Promise.all(keys.map(async (key): Promise<Tile> => {
    const [value, previous] = await Promise.all([metric(ws, key, month), metric(ws, key, addMonths(month, -1))]);
    return { key, value, previous };
  }));
