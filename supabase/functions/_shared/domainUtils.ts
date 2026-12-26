/** Consumer email domains — treat as Personal / person accounts, not company domain. */
export const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "icloud.com",
  "protonmail.com",
  "proton.me",
  "aol.com",
  "me.com",
]);

export function extractDomain(email: string): string | null {
  const e = (email ?? "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 0 || at === e.length - 1) return null;
  const d = e.slice(at + 1).trim();
  return d.length > 0 ? d : null;
}

export function deriveAccountName(domain: string): string {
  const d = domain.trim().toLowerCase();
  if (!d) return "";
  return d.split(".")[0] || d;
}

export function isFreeEmailDomain(domain: string | null | undefined): boolean {
  if (!domain) return true;
  return FREE_EMAIL_DOMAINS.has(domain.trim().toLowerCase());
}
