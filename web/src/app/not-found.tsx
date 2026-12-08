import { Mark } from "@/components/Logo";

export default function NotFound() {
  return (
    <main className="grid min-h-[100dvh] place-items-center p-6">
      <div className="panel w-full max-w-md rounded-[26px] p-8 text-center">
        <div className="mb-4 flex justify-center"><Mark size={40} /></div>
        <h1 className="page-title mb-2">Page not found</h1>
        <p className="mb-6 text-fg2">This page doesn&apos;t exist or has moved.</p>
        <a className="btn-primary" href="/">Go to my dashboard</a>
      </div>
    </main>
  );
}
