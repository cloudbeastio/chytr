import type { Metadata } from "next";
import "./globals.css";
// Goose New UI tokens: the single theme source (also feeds auth-pages, T#######).
import "./goose-theme.css";

export const metadata: Metadata = {
  title: "Chytr Cockpit",
  description: "Tasks, approvals, and comments over cb-main",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
