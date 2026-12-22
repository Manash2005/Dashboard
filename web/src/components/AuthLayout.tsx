import Link from "next/link";
import { Logo } from "@/components/Logo";

/** The frame shared by sign-in, sign-up and password pages. */
export function AuthLayout({ title, sub, children, footer }: {
  title: string;
  sub?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <main className="flex min-h-[100dvh] items-center justify-center p-5">
      <div className="w-full max-w-sm">
        <Link href="/login" aria-label="Founder OS sign in"><Logo size={36} /></Link>
        <h1 className="page-title mt-8">{title}</h1>
        {sub && <p className="mt-2 text-fg2">{sub}</p>}
        <div className="mt-6">{children}</div>
        {footer && <div className="mt-5 text-center text-sm text-fg2">{footer}</div>}
        <DatabaseBadge />
      </div>
    </main>
  );
}

/** True when the app talks to the Supabase stack on this computer rather than a hosted project. */
const usesLocalDatabase = () =>
  /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");

/**
 * While developing, says which database sign-ins go to. The local database and production keep
 * separate accounts, so an account made against one gets "do not match" on the other.
 */
function DatabaseBadge() {
  if (process.env.NODE_ENV !== "development") return null;
  const local = usesLocalDatabase();
  return (
    <p className={`mt-6 rounded-xl px-3.5 py-2.5 text-center text-xs ${local ? "bg-sunken text-fg2" : "bg-attention-tint text-attention"}`}>
      {local
        ? "Development: local database. Accounts made here exist only on this computer."
        : "Development: production database. Accounts and data made here are real."}
    </p>
  );
}

/** Supabase's messages, in plain words where they are unclear. */
export function authMessage(e: unknown, fallback: string): string {
  const m = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : "";
  if (/already registered|already been registered|already exists/i.test(m)) return "An account with this email already exists. Sign in instead.";
  if (/invalid login credentials/i.test(m)) return "That email and password do not match.";
  if (/email not confirmed/i.test(m)) return "Confirm your email first: open the link we sent you.";
  if (/password should be at least|weak password|password is known/i.test(m)) return "Choose a stronger password: at least 8 characters, not a common one.";
  if (/rate limit|too many/i.test(m)) return "Too many attempts. Wait a minute and try again.";
  if (/failed to fetch|network/i.test(m)) {
    return usesLocalDatabase()
      ? "Could not reach the local database. Start Docker Desktop, then run npx supabase start, and try again."
      : "Could not reach the server. Check your connection and try again.";
  }
  return m || fallback;
}

export const MIN_PASSWORD = 8;
