import { getCockpitDash } from "@/lib/cockpitDash";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { domainCodeExists } from "@/lib/domains";

/** GET /cockpit/api/dash?domain=<catalog code>|all — cockpit_dash aggregate. */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const raw = url.searchParams.get("domain");
  let domain: string | null = null;
  if (raw && raw !== "all") {
    try {
      domain = (await domainCodeExists(auth.sb, raw)).ok ? raw : null;
    } catch {
      domain = null;
    }
  }

  try {
    const data = await getCockpitDash(auth.sb, domain, auth.user.id);
    return jsonOk({ ok: true, data });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const missing =
      /cockpit_dash/i.test(msg) &&
      (/does not exist|Could not find|PGRST202|42883/i.test(msg) ||
        /function/i.test(msg));
    return jsonErr(
      missing
        ? "cockpit_dash RPC not applied yet — merge migration 20260811020000"
        : msg,
      missing ? 503 : 500,
    );
  }
}
