import type { Metadata } from "next";
import "@fontsource/fraunces/400.css";
import "@fontsource/fraunces/400-italic.css";
import "@fontsource/fraunces/500.css";
import "@fontsource/fraunces/600.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import { AuthProvider } from "@/lib/auth-context";
import { OfflineSyncInit } from "@/components/offline-sync-init";
import "./globals.css";

export const metadata: Metadata = {
  title: "Stock Journal",
  description: "A trading ledger for NSE equities and F&O — every trade, dated and stamped.",
  manifest: "/manifest.json",
  // iOS ignores manifest.json's icons entirely and needs its own
  // apple-touch-icon link — Next's Metadata API renders that (plus a
  // regular favicon link) from this field.
  icons: {
    icon: "/icons/icon-512.png",
    apple: "/icons/apple-touch-icon.png",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AuthProvider>
          <OfflineSyncInit />
          {children}
        </AuthProvider>
      </body>
    </html>
  );
}
