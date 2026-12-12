import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { env } from "@/lib/env";
import "./globals.css";

const playfair = localFont({
  src: [
    { path: "../fonts/playfair-display-latin-700.woff2", weight: "700", style: "normal" },
    { path: "../fonts/playfair-display-latin-800.woff2", weight: "800", style: "normal" },
    { path: "../fonts/playfair-display-latin-900.woff2", weight: "900", style: "normal" },
  ],
  variable: "--font-playfair",
  display: "swap",
});

const inter = localFont({
  src: [
    { path: "../fonts/inter-latin-400.woff2", weight: "400", style: "normal" },
    { path: "../fonts/inter-latin-500.woff2", weight: "500", style: "normal" },
    { path: "../fonts/inter-latin-600.woff2", weight: "600", style: "normal" },
    { path: "../fonts/inter-latin-700.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(env.siteUrl()),
  title: {
    default: "Verse — Your book. Understood.",
    template: "%s · Verse",
  },
  description:
    "Verse is the AI editorial workspace that understands your entire manuscript — catch story inconsistencies, track every character, map your timeline, and ask your book anything, with evidence.",
  applicationName: "Verse",
  openGraph: { type: "website", siteName: "Verse", locale: "en_US" },
  twitter: { card: "summary_large_image" },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = { themeColor: "#faf8f3" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${playfair.variable} ${inter.variable} h-full`}>
      <body className="min-h-full bg-ivory text-ink">{children}</body>
    </html>
  );
}
