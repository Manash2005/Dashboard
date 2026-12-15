"use client";

import { AnimatePresence, motion } from "motion/react";
import { FileUp, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Note } from "@/components/kit";
import { Field, Sheet } from "@/components/Sheet";
import {
  COURIERS, FILE_KINDS, MAX_BYTES, describeStats, detectKind, rowCount, sha256Hex,
  type FileKind, type UploadStats,
} from "@/lib/csv";
import { supabase } from "@/lib/supabase";
import { ago } from "@/lib/sync";
import { useLoad } from "@/lib/useLoad";

type Upload = {
  id: string;
  status: "queued" | "processing" | "committed" | "failed";
  file_kind: FileKind;
  options: { courier?: string } | null;
  stats: UploadStats | null;
  error: string | null;
  created_at: string;
  committed_at: string | null;
  raw_files: { original_name: string } | null;
};

type Picked = { file: File; text: string; rows: number; reason: string | null };

const KIND_LABEL = Object.fromEntries(FILE_KINDS.map((k) => [k.id, k.label])) as Record<FileKind, string>;

/**
 * "Upload CSV" on the Connections page: exports from Shopify, Razorpay and couriers. The file is stored
 * as it is and read by the sync worker with the same code as a sync; what Founder OS already has is
 * skipped, so nothing is counted twice. Lists recent uploads with what each one added.
 */
export function CsvUpload({ workspaceId, permissions }: { workspaceId: string; permissions: Set<string> }) {
  const canUpload = permissions.has("imports.write");
  const allowed = FILE_KINDS.filter((k) => permissions.has(k.permission));
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [kind, setKind] = useState<FileKind | "">("");
  const [courier, setCourier] = useState("velocity");
  const [otherCourier, setOtherCourier] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const loaded = useLoad(JSON.stringify([workspaceId, version]), async () => {
    const { data, error } = await supabase().from("imports")
      .select("id, status, file_kind, options, stats, error, created_at, committed_at, raw_files(original_name)")
      .eq("workspace_id", workspaceId)
      .not("file_kind", "is", null)
      .order("created_at", { ascending: false })
      .limit(8);
    if (error) throw new Error(error.message);
    return (data ?? []) as unknown as Upload[];
  }, { keep: true });
  const uploads = loaded?.data ?? [];

  // while a file waits or is being read, refresh every few seconds
  const waiting = uploads.some((u) => u.status === "queued" || u.status === "processing");
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setVersion((v) => v + 1), 5000);
    return () => clearInterval(t);
  }, [waiting]);

  async function choose(file: File | undefined) {
    setError(null);
    setFlash(null);
    if (!file) return;
    if (!/\.csv$/i.test(file.name) && file.type !== "text/csv") {
      setError("Choose a .csv file. In Excel, use File › Save As › CSV.");
      return;
    }
    if (file.size === 0 || file.size > MAX_BYTES) {
      setError(file.size === 0 ? "That file is empty." : "That file is over 25 MB. Export a shorter date range.");
      return;
    }
    const text = await file.text();
    const detected = detectKind(text);
    const guess = detected.kind && allowed.some((k) => k.id === detected.kind) ? detected.kind : "";
    setKind(guess);
    setPicked({ file, text, rows: rowCount(text), reason: detected.kind ? null : detected.reason });
  }

  function close() {
    setPicked(null);
    setBusy(false);
    if (input.current) input.current.value = "";
  }

  async function upload() {
    if (!picked || !kind) return;
    const courierKey = courier === "other"
      ? otherCourier.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")
      : courier;
    if (kind === "courier_report" && !/^[a-z][a-z0-9_]{1,39}$/.test(courierKey)) {
      setError("Type the courier's name, for example Bluedart.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const bytes = await picked.file.arrayBuffer();
      const sha = await sha256Hex(bytes);
      const path = `${workspaceId}/uploads/${sha}.csv`;
      const db = supabase();
      // the bucket keeps files as received and never overwrites: the same file again is already there
      const put = await db.storage.from("raw-files").upload(path, bytes, { contentType: "text/csv", upsert: false });
      if (put.error && !/exists|duplicate/i.test(put.error.message)) throw new Error(put.error.message);
      const { data, error } = await db.rpc("csv_upload_submit", {
        p_workspace_id: workspaceId, p_file_kind: kind,
        p_options: kind === "courier_report" ? { courier: courierKey } : {},
        p_storage_path: path, p_name: picked.file.name, p_sha256: sha, p_size: picked.file.size,
      });
      if (error) throw new Error(error.message);
      const result = data as { status: "queued" | "duplicate"; name?: string; uploaded_at?: string };
      setFlash(result.status === "duplicate"
        ? `You already uploaded this exact file${result.uploaded_at ? ` (${ago(result.uploaded_at)})` : ""}, so nothing was added again.`
        : "Uploaded. Founder OS is reading it now; new rows appear in a few minutes.");
      close();
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The upload did not go through. Try again.");
      setBusy(false);
    }
  }

  const statusLine = (u: Upload) => {
    if (u.status === "queued") return { tone: "text-fg2", text: "Waiting to be read" };
    if (u.status === "processing") return { tone: "text-fg2", text: "Reading…" };
    if (u.status === "failed") return { tone: "text-loss", text: u.error ? sentence(u.error) : "Could not be read." };
    return { tone: "text-fg2", text: describeStats(u.stats) };
  };

  return (
    <section className="mt-8" aria-labelledby="uploads-title">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="uploads-title" className="section-title">Upload a CSV</h2>
          <p className="mt-1 text-sm text-fg2">
            Exports from Shopify, Razorpay or your courier, for months or data a connection does not cover.
            Anything Founder OS already has is skipped, so nothing is counted twice.
          </p>
        </div>
        {canUpload && allowed.length > 0 && (
          <>
            <input ref={input} type="file" accept=".csv,text/csv" className="sr-only" id="csv-file"
              onChange={(e) => void choose(e.target.files?.[0])} />
            <button className="btn-primary" onClick={() => input.current?.click()}>
              <FileUp className="h-4 w-4" aria-hidden="true" /> Upload CSV
            </button>
          </>
        )}
      </div>

      <div role="status" aria-live="polite" className="empty:hidden">
        <AnimatePresence>
          {flash && (
            <motion.p initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              className="mb-3 rounded-xl bg-gain-tint px-4 py-2.5 text-sm text-gain">{flash}</motion.p>
          )}
        </AnimatePresence>
      </div>
      {error && !picked && <div className="mb-3"><Note tone="error">{error}</Note></div>}
      {loaded?.error && <Note tone="error">Could not load your uploads: {loaded.error}</Note>}

      {uploads.length > 0 && (
        <ul className="card divide-y divide-border p-0">
          {uploads.map((u) => {
            const line = statusLine(u);
            return (
              <li key={u.id} className="flex flex-col gap-1 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{u.raw_files?.original_name ?? "Upload"}</span>
                  <span className="text-xs text-fg2">
                    {KIND_LABEL[u.file_kind]}{u.options?.courier ? ` · ${u.options.courier}` : ""} · {ago(u.created_at)}
                  </span>
                </span>
                <span className={`flex items-center gap-1.5 text-sm sm:text-right ${line.tone}`}>
                  {(u.status === "queued" || u.status === "processing") && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  {line.text}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <Sheet open={picked !== null} onClose={close} title="Upload a CSV"
        sub={picked ? `${picked.file.name} · ${picked.rows.toLocaleString("en-IN")} rows` : undefined}>
        {picked && (
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void upload(); }}>
            {picked.reason && <Note>{picked.reason}</Note>}
            <Field label="What is this file?" hint={FILE_KINDS.find((k) => k.id === kind)?.hint}>
              <select className="field cursor-pointer" value={kind} onChange={(e) => setKind(e.target.value as FileKind)} required>
                <option value="" disabled>Choose…</option>
                {allowed.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
              </select>
            </Field>
            {kind === "courier_report" && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Courier">
                  <select className="field cursor-pointer" value={courier} onChange={(e) => setCourier(e.target.value)}>
                    {COURIERS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </Field>
                {courier === "other" && (
                  <Field label="Courier name">
                    <input className="field" value={otherCourier} onChange={(e) => setOtherCourier(e.target.value)}
                      placeholder="Bluedart" autoComplete="off" required />
                  </Field>
                )}
              </div>
            )}
            <p className="text-xs text-fg2">
              Founder OS keeps the file exactly as uploaded. Rows it already has, from a connection or an earlier
              upload, are skipped; when a connection later brings the same order or settlement in, the connection&apos;s
              figures replace the file&apos;s.
            </p>
            {error && <p role="alert" className="text-sm text-loss">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-quiet" onClick={close} disabled={busy}>Cancel</button>
              <button className="btn-primary" disabled={busy || !kind}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FileUp className="h-4 w-4" aria-hidden="true" />}
                Upload
              </button>
            </div>
          </form>
        )}
      </Sheet>
    </section>
  );
}

const sentence = (s: string) => {
  const t = s.trim();
  return t ? `${t[0].toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? "" : "."}` : t;
};
