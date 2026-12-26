import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

type Secrets = {
  base_url?: string | null;
  api_key?: string | null;
};

/** POST /cockpit/api/integrations/chytr/backfill — ask chytr to push a page. */
export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJson<{
    batch_size?: number;
    max_batches?: number;
    repo?: string;
    reset?: boolean;
  }>(request);

  try {
    const { data, error } = await auth.sb.rpc("chytr_integration_get_secrets");
    if (error) throw new Error(error.message);
    const secrets = (data ?? {}) as Secrets;
    const base = (secrets.base_url ?? "").replace(/\/+$/, "");
    const key = (secrets.api_key ?? "").trim();
    if (!base || !key) {
      return jsonOk({ ok: false, error: "not_configured" });
    }

    const res = await fetch(`${base}/api/v1/cbmain-sync/backfill`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        batch_size: body?.batch_size ?? 200,
        max_batches: body?.max_batches ?? 5,
        repo: body?.repo,
        reset: body?.reset ?? false,
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      return jsonOk({
        ok: false,
        error: `chytr backfill HTTP ${res.status}`,
        body: out,
      });
    }
    return jsonOk({ ok: true, backfill: out });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
