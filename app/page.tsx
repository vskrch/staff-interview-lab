import Link from "next/link";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 px-6 py-16">
      <h1 className="text-4xl font-semibold tracking-tight">Staff Interview Lab</h1>
      <p className="text-lg text-muted-foreground">
        Practice system design interviews locally. Nothing leaves this machine except
        calls to the configured model provider.
      </p>
      <Link className="text-primary underline" href="/interview">
        Open the interview screen
      </Link>
    </main>
  );
}
