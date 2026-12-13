import Link from "next/link";

/** Render 404s per request so the CSP nonce matches the page's scripts. */
export const dynamic = "force-dynamic";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center px-6">
      <p className="label">404</p>
      <h1 className="font-display mt-3 text-5xl tracking-tight">
        Page not found.
      </h1>
      <p className="mt-4 max-w-sm text-sm leading-6 text-muted-foreground">
        That room is not in this lab. The ledger, the whiteboard and every
        session stay on this machine.
      </p>
      <Link
        href="/"
        className="mt-6 inline-flex w-fit items-center gap-2 rounded-full border border-primary/40 bg-primary/10 px-4 py-2 text-sm text-primary transition-colors hover:bg-primary/15"
      >
        Back to setup
      </Link>
    </main>
  );
}
