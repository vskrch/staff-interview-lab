import type React from "react";
import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Toaster } from "sonner";

export const metadata: Metadata = {
  title: "Staff Interview Lab — live system design interviews",
  description:
    "A voice-first system design mock interview with an AI interviewer, a live whiteboard and an evidence-backed debrief.",
};

export const viewport: Viewport = {
  themeColor: "#0b0d0a",
  colorScheme: "dark",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen font-sans antialiased">
        {children}
        <Toaster richColors />
      </body>
    </html>
  );
}
