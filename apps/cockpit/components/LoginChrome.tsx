"use client";

import { BrandMark } from "@/components/BrandMark";

/** Goose-themed chrome for /login (no sidebar; activates :root:has(.app-shell.goose) tokens). */
export function LoginChrome({ children }: { children: React.ReactNode }) {
  return (
    <div className="app-shell goose login-shell">
      <div className="login-brand" aria-label="Chytr Cockpit">
        <span className="brand">
          <BrandMark logo={false} name={null} />
        </span>
      </div>
      {children}
    </div>
  );
}