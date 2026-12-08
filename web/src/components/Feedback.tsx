"use client";

import { AnimatePresence, motion } from "motion/react";
import { Check, Loader2, MessageSquarePlus, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { E_OUT } from "@/components/kit";
import { supabase } from "@/lib/supabase";

/** "Send feedback" in the top bar: goes straight to the Founder OS team's admin console. */
export function FeedbackButton({ workspaceId }: { workspaceId: string | null }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    field.current?.focus();
    const close = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const outside = (e: MouseEvent) => panel.current && !panel.current.parentElement?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("keydown", close);
    document.addEventListener("mousedown", outside);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("mousedown", outside);
    };
  }, [open]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError("");
    const { error } = await supabase().rpc("send_feedback", { p_message: text, p_page: pathname, p_workspace_id: workspaceId });
    setBusy(false);
    if (error) return setError(error.message);
    setText("");
    setSent(true);
    setTimeout(() => {
      setSent(false);
      setOpen(false);
    }, 1800);
  }

  return (
    <div className="relative">
      <motion.button type="button" whileHover={{ y: -2 }} onClick={() => setOpen((o) => !o)} aria-expanded={open}
        aria-haspopup="dialog" aria-label="Send feedback"
        className="flex h-11 cursor-pointer items-center gap-2 rounded-full bg-surface px-3 text-sm font-medium sm:h-12 sm:px-4">
        <MessageSquarePlus className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
        <span className="hidden md:inline">Feedback</span>
      </motion.button>
      <AnimatePresence>
        {open && (
          <motion.div ref={panel} role="dialog" aria-label="Send feedback"
            initial={{ opacity: 0, y: -6, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.25, ease: E_OUT }}
            className="card absolute right-0 top-[calc(100%+10px)] z-50 w-[min(22rem,calc(100vw-2rem))] p-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <p className="font-semibold">Tell us what to fix or add</p>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="-m-1 cursor-pointer p-1 text-fg2 hover:text-fg1">
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            {sent ? (
              <p className="mt-4 flex items-center gap-2 text-sm text-gain" role="status">
                <Check className="h-4 w-4" aria-hidden="true" /> Thank you. The Founder OS team reads every note.
              </p>
            ) : (
              <form onSubmit={send} className="mt-3">
                <label htmlFor="feedback-text" className="sr-only">Your feedback</label>
                <textarea id="feedback-text" ref={field} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000}
                  rows={5} placeholder="What was confusing, wrong or missing?" className="field w-full resize-y" />
                <p className="mt-1.5 text-xs text-fg2">Goes to the Founder OS team with your email and this page. Please don&apos;t paste passwords.</p>
                {error && <p role="alert" className="mt-2 text-sm text-loss">{error}</p>}
                <button className="btn-primary btn-sm mt-3" disabled={busy || !text.trim()}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />} Send
                </button>
              </form>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
