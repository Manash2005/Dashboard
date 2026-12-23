import { redirect } from "next/navigation";

// Analytics became the MIS. Old links and bookmarks land there with their filters.
export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (typeof v === "string") q.set(k, v);
  redirect(q.size ? `/mis?${q}` : "/mis");
}
