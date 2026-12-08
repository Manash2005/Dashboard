"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Note } from "@/components/kit";
import { useWorkspace } from "@/components/Workspace";
import { landingHref } from "@/lib/nav";

/** Home: the first page in the sidebar this user can open (Analytics for most roles). */
export default function Home() {
  const { permissions } = useWorkspace();
  const router = useRouter();
  const to = landingHref(permissions);
  useEffect(() => {
    if (to) router.replace(to);
  }, [router, to]);
  return to ? null : <Note>Your role does not include any dashboards yet. Ask a founder of this company if you need them.</Note>;
}
