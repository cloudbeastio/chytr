import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { isServiceRequest } from "../_shared/serviceAuth.ts";

// entity-extractor retired: chunk→entity direct linking removed.
// Entities are grounded in activities only via email_*_bridges + search_entities.record_id.
// Structural entity creation handled by sidecar trigger on CRM inserts.
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  if (!isServiceRequest(req)) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
  }
  return new Response(
    JSON.stringify({ ok: true, retired: true, entities_linked: 0 }),
    { headers: { "Content-Type": "application/json" } },
  );
});
