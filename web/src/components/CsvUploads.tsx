"use client";

import { Download, FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Note } from "@/components/kit";
import { Sheet } from "@/components/Sheet";
import { useWorkspace } from "@/components/Workspace";
import { ago } from "@/lib/sync";
import { fileSize, parseCsv, sha256Hex, type ParsedCsv } from "@/lib/csv";
import { supabase } from "@/lib/supabase";
import { useLoad } from "@/lib/useLoad";

/**
 * CSV uploads on the Connections page: upload a CSV, see the list, open one to read it.
 *
 * Files are kept exactly as uploaded (Storage bucket raw-files, under <workspace>/csv/, and a
 * raw_files row; both are insert-only). Uploading stores and shows a file; it does not add
 * anything to the ledger, so nothing here can count revenue twice.
 */

const MAX_BYTES = 25 * 1024 * 1024; // raw_files.size_bytes check
const SHOW_ROWS = 500;

type Upload = {
  id: string;
  storage_path: string;
  original_name: string;
  size_bytes: number;
  created_at: string;
  rows: number | null;
  columns: number | null;
};

type Viewing = { upload: Upload; csv?: ParsedCsv; url?: string; error?: string };

export function CsvUploads() {
  const { workspaceId, permissions, userId } = useWorkspace();
  const canRead = permissions.has("imports.read");
  const canWrite = permissions.has("imports.write");
  const input = useRef<HTMLInputElement>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [viewing, setViewing] = useState<Viewing | null>(null);

  const loaded = useLoad(JSON.stringify([workspaceId, version, canRead]), async () => {
    if (!canRead) return [];
    const db = supabase();
    const [files, imports] = await Promise.all([
      db.from("raw_files")
        .select("id, storage_path, original_name, size_bytes, created_at")
        .eq("workspace_id", workspaceId)
        .eq("mime_type", "text/csv")
        .order("created_at", { ascending: false })
        .limit(200),
      db.from("imports")
        .select("raw_file_id, stats")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(500),
    ]);
    if (files.error) throw new Error(files.error.message);
    if (imports.error) throw new Error(imports.error.message);
    const stats = new Map<string, { rows_read?: number; columns?: number }>();
    for (const i of (imports.data ?? []) as { raw_file_id: string; stats: { rows_read?: number; columns?: number } | null }[]) {
      if (!stats.has(i.raw_file_id) && i.stats) stats.set(i.raw_file_id, i.stats);
    }
    return ((files.data ?? []) as Omit<Upload, "rows" | "columns">[]).map((f) => ({
      ...f, rows: stats.get(f.id)?.rows_read ?? null, columns: stats.get(f.id)?.columns ?? null,
    }));
  }, { keep: true });

  async function upload(file: File) {
    setMessage(null);
    if (!/\.csv$/i.test(file.name)) {
      setMessage({ tone: "error", text: `${file.name} is not a CSV file. Choose a file ending in .csv.` });
      return;
    }
    if (file.size === 0) {
      setMessage({ tone: "error", text: `${file.name} is empty.` });
      return;
    }
    if (file.size > MAX_BYTES) {
      setMessage({ tone: "error", text: `${file.name} is ${fileSize(file.size)}. The limit is 25 MB.` });
      return;
    }
    setBusy(true);
    try {
      const bytes = await file.arrayBuffer();
      const text = new TextDecoder("utf-8").decode(bytes);
      const parsed = parseCsv(text);
      if (parsed.header.length === 0) throw new Error(`${file.name} has no rows.`);
      const sha = await sha256Hex(bytes);
      const db = supabase();

      // the same bytes twice would break the (workspace, sha256) rule, and stored files cannot be
      // removed, so check before uploading
      const existing = await db.from("raw_files").select("original_name, created_at")
        .eq("workspace_id", workspaceId).eq("sha256", sha).maybeSingle();
      if (existing.error) throw new Error(existing.error.message);
      if (existing.data) {
        setMessage({ tone: "error", text: `This file is already uploaded, as ${existing.data.original_name} (${ago(existing.data.created_at)}).` });
        return;
      }

      const id = crypto.randomUUID();
      const path = `${workspaceId}/csv/${id}.csv`;
      const stored = await db.storage.from("raw-files").upload(path, new Blob([bytes], { type: "text/csv" }), {
        contentType: "text/csv", upsert: false,
      });
      if (stored.error) throw new Error(`Could not store the file: ${stored.error.message}`);

      const row = await db.from("raw_files").insert({
        id, workspace_id: workspaceId, storage_path: path, original_name: file.name.slice(0, 255),
        mime_type: "text/csv", sha256: sha, size_bytes: file.size, uploaded_by: userId,
      });
      if (row.error) throw new Error(`Could not save the upload: ${row.error.message}`);

      const imp = await db.from("imports").insert({
        workspace_id: workspaceId, raw_file_id: id, status: "uploaded", created_by: userId,
        stats: { rows_read: parsed.rows.length, columns: parsed.header.length },
      });
      // the file itself is saved; a missing row count is not worth failing the upload over
      if (imp.error) console.warn("import record not saved:", imp.error.message);

      setMessage({ tone: "ok", text: `Uploaded ${file.name}: ${parsed.rows.length.toLocaleString("en-IN")} rows.` });
      setVersion((v) => v + 1);
    } catch (e) {
      setMessage({ tone: "error", text: e instanceof Error ? e.message : "Could not upload the file." });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function open(u: Upload) {
    setViewing({ upload: u });
    const { data, error } = await supabase().storage.from("raw-files").download(u.storage_path);
    if (error || !data) {
      const missing = !error || /not found/i.test(error.message);
      setViewing({ upload: u, error: missing
        ? "The stored copy of this file could not be found, so it cannot be shown."
        : `Could not open the file: ${error.message}` });
      return;
    }
    const csv = parseCsv(await data.text());
    setViewing((v) => (v?.upload.id === u.id ? { upload: u, csv, url: URL.createObjectURL(data) } : v));
  }

  function close() {
    if (viewing?.url) URL.revokeObjectURL(viewing.url);
    setViewing(null);
  }

  if (!canRead && !canWrite) return null;
  const uploads = loaded?.data;

  return (
    <section className="mt-8" aria-labelledby="csv-uploads">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="csv-uploads" className="section-title">CSV uploads</h2>
          <p className="mt-1 text-sm text-fg2">
            Upload any CSV export (orders, settlements, courier reports, bank statements). Select a file in the list to view it.
          </p>
        </div>
        {canWrite && (
          <>
            <input ref={input} type="file" accept=".csv,text/csv" className="sr-only" id="csv-file"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} disabled={busy} />
            <button className="btn-primary" onClick={() => input.current?.click()} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="h-4 w-4" aria-hidden="true" />}
              {busy ? "Uploading…" : "Upload CSV"}
            </button>
          </>
        )}
      </div>

      <div role="status" aria-live="polite" className="empty:hidden">
        {message && (
          <p className={`mb-3 rounded-xl px-4 py-2.5 text-sm ${message.tone === "ok" ? "bg-gain-tint text-gain" : "bg-loss-tint text-loss"}`}>
            {message.text}
          </p>
        )}
      </div>

      {loaded?.error ? (
        <Note tone="error">Could not load your uploads: {loaded.error}</Note>
      ) : !canRead ? null : !uploads ? (
        <p className="text-sm text-fg2">Loading…</p>
      ) : uploads.length === 0 ? (
        <div className="card flex items-center gap-3 text-sm text-fg2">
          <FileSpreadsheet className="h-5 w-5 flex-none" aria-hidden="true" /> No CSV files uploaded yet.
        </div>
      ) : (
        <div className="thin-scroll overflow-x-auto rounded-[20px] bg-surface shadow-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-fg3">
                <th className="px-5 py-3.5 font-medium">File</th>
                <th className="px-5 py-3.5 text-right font-medium">Rows</th>
                <th className="hidden px-5 py-3.5 text-right font-medium sm:table-cell">Size</th>
                <th className="px-5 py-3.5 font-medium">Uploaded</th>
              </tr>
            </thead>
            <tbody>
              {uploads.map((u) => (
                <tr key={u.id} className="cursor-pointer border-t border-border transition-colors hover:bg-sunken"
                  onClick={() => void open(u)}>
                  <td className="px-5 py-3">
                    <button type="button" className="flex cursor-pointer items-center gap-2 text-left font-medium hover:underline"
                      onClick={(e) => { e.stopPropagation(); void open(u); }}>
                      <FileSpreadsheet className="h-4 w-4 flex-none text-primary-text" aria-hidden="true" />
                      <span className="break-all">{u.original_name}</span>
                    </button>
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums text-fg2">{u.rows?.toLocaleString("en-IN") ?? "–"}</td>
                  <td className="hidden px-5 py-3 text-right tabular-nums text-fg2 sm:table-cell">{fileSize(u.size_bytes)}</td>
                  <td className="whitespace-nowrap px-5 py-3 text-fg2" title={new Date(u.created_at).toLocaleString("en-IN")}>{ago(u.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Sheet open={!!viewing} onClose={close} wide title={viewing?.upload.original_name ?? ""}
        sub={viewing?.csv ? `${viewing.csv.rows.length.toLocaleString("en-IN")} rows · ${viewing.csv.header.length} columns` : undefined}>
        {viewing?.error ? (
          <Note tone="error">{viewing.error}</Note>
        ) : !viewing?.csv ? (
          <p className="flex items-center gap-2 text-sm text-fg2"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Opening…</p>
        ) : (
          <CsvTable csv={viewing.csv} url={viewing.url} name={viewing.upload.original_name} />
        )}
      </Sheet>
    </section>
  );
}

function CsvTable({ csv, url, name }: { csv: ParsedCsv; url?: string; name: string }) {
  const width = Math.max(csv.header.length, ...csv.rows.slice(0, SHOW_ROWS).map((r) => r.length));
  const cols = Array.from({ length: width }, (_, i) => csv.header[i] ?? `Column ${i + 1}`);
  const shown = csv.rows.slice(0, SHOW_ROWS);
  return (
    <div>
      <div className="thin-scroll max-h-[65dvh] overflow-auto rounded-2xl border border-border">
        <table className="w-max min-w-full text-sm">
          <thead className="sticky top-0 bg-sunken">
            <tr className="text-left">
              <th className="px-3 py-2 text-right font-medium text-fg3">#</th>
              {cols.map((h, i) => <th key={i} className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, ri) => (
              <tr key={ri} className="border-t border-border">
                <td className="px-3 py-1.5 text-right tabular-nums text-fg3">{ri + 1}</td>
                {cols.map((_, ci) => (
                  <td key={ci} className="max-w-[320px] truncate whitespace-nowrap px-3 py-1.5" title={r[ci] ?? ""}>{r[ci] ?? ""}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="px-3 py-4 text-sm text-fg2">The file has a header row and no data rows.</p>}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-fg2">
        <span>{csv.rows.length > SHOW_ROWS ? `Showing the first ${SHOW_ROWS} of ${csv.rows.length.toLocaleString("en-IN")} rows.` : ""}</span>
        {url && (
          <a className="btn-quiet btn-sm" href={url} download={name}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> Download
          </a>
        )}
      </div>
    </div>
  );
}
