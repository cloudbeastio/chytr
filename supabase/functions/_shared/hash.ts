/** SHA-256 hex of UTF-8 string (matches Postgres extensions.digest(convert_to(...),'sha256')) */
export async function sha256Hex(plain: string): Promise<string> {
  const data = new TextEncoder().encode(plain);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
