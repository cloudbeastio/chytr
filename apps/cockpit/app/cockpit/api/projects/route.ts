import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { enrichProjectLookups } from "@/lib/enrichProjectLookups";
import { filterProjectsByQuery, parseSearchQ } from "@/lib/mirrorListSearch";
import {
  INACTIVE_PROJECT_STATUSES,
  PROJECT_TYPE_VALUES,
  type ProjectListItem,
  type ProjectListPayload,
} from "@/lib/projects";

/**
 * GET /cockpit/api/projects — the Projects surface list (rollout 7c-0a).
 *
 * Reads `cockpit_projects_list` rather than the `cockpit_data` projects slice.
 * That slice was blind in two independent ways (E41 + the orphan case), and
 * only one of them was the cap:
 *   - `LIMIT 50` against 104 live projects — half were never returned;
 *   - `WHERE owner_user_id = <caller>` — the one project with a NULL owner
 *     ("Examplepartner DQ360") was unreachable at ANY limit.
 * Both matter here because this route backs the Projects page AND the
 * TasksBoard project picker, so the cap was also silently hiding half the
 * projects a task could be assigned to.
 *
 * Uncapped by default (104 rows is trivial). `?limit=&offset=` are honored for
 * callers that want a page; `total` is always the full count so a paged caller
 * can render correct controls rather than truncating invisibly.
 *
 * Account/client-account names are resolved inside the RPC, so this no longer
 * needs the `enrichAccountNames` round-trip.
 *
 * ## Inactive projects are hidden by default (the operator, 2026-08-10)
 *
 * *"filter out all cancelled and archived projects on the projects page."* 22 of
 * the 104 rows are `cancelled`, and they were crowding out the 82 that are live.
 *
 * For projects, **cancelled IS archived** — one status, reached two ways. The
 * `projects_status_check` CHECK is
 * `active | paused | stuck | completed | cancelled`, so there is no `archived`
 * value to filter: `ARCHIVE_FIELD` (lib/api/entityWrite.ts) writes `cancelled`
 * for an archive, and `project_delete` (the D24 soft delete) also writes
 * `cancelled` plus a `project_delete_log` row. `archived` is still listed in
 * `INACTIVE_PROJECT_STATUSES` defensively — it costs nothing and means a future
 * CHECK widening cannot silently un-hide rows.
 *
 * **`?include_inactive=1` brings them back.** The Projects board requests it
 * when the status chip is All or Cancelled. That escape hatch is load-bearing:
 * a soft-deleted project's only route to `ProjectCleanupPanel`'s Undo is the
 * drawer, and the drawer opens from this list. Filtering with no way back would
 * make the D24 undo unreachable in the UI.
 *
 * **Filtering happens here, before paging, and the RPC is always called
 * uncapped.** Paging in the RPC and filtering afterwards would report a `total`
 * that counts rows the caller can never see, and would hand back short pages
 * with no explanation. 104 rows is well inside what this route can page itself.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const q = parseSearchQ(url);
  const rawLimit = url.searchParams.get("limit");
  const rawOffset = url.searchParams.get("offset");
  const rawInclude = url.searchParams.get("include_inactive");
  const includeInactive = rawInclude === "1" || rawInclude === "true";
  const rawProjectType = url.searchParams.get("project_type");
  let projectTypeFilter: string | null = null;
  if (rawProjectType !== null && rawProjectType !== "" && rawProjectType !== "all") {
    if (!(PROJECT_TYPE_VALUES as readonly string[]).includes(rawProjectType)) {
      return jsonErr(
        `project_type must be one of: ${PROJECT_TYPE_VALUES.join(", ")}`,
      );
    }
    projectTypeFilter = rawProjectType;
  }

  let limit: number | null = null;
  if (rawLimit !== null && rawLimit !== "") {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1) {
      return jsonErr("limit must be a positive integer");
    }
    limit = n;
  }

  let offset = 0;
  if (rawOffset !== null && rawOffset !== "") {
    const n = Number(rawOffset);
    if (!Number.isInteger(n) || n < 0) {
      return jsonErr("offset must be a non-negative integer");
    }
    offset = n;
  }

  try {
    // Always uncapped — this route does its own filtering and paging so that
    // `total` describes what the caller can actually reach. See the docstring.
    const { data, error } = await auth.sb.rpc("cockpit_projects_list", {
      p_limit: null,
      p_offset: 0,
    });
    if (error) throw new Error(error.message);
    const payload = (data ?? {}) as ProjectListPayload;
    const all = (payload.items ?? []) as ProjectListItem[];

    const activeOrAll = includeInactive
      ? all
      : all.filter(
          (p) => !INACTIVE_PROJECT_STATUSES.has((p.status || "").toLowerCase()),
        );
    // Reported so the UI can say "N hidden" rather than leaving the operator to
    // wonder where a project went — a silent filter is the same failure mode as
    // a silent cap (rollout 7c-0a).
    const hiddenInactive = all.length - activeOrAll.length;

    // DoD-W1-API-008: ?project_type=team (route-level, same as status chips).
    const byType = projectTypeFilter
      ? activeOrAll.filter((p) => (p.project_type || "") === projectTypeFilter)
      : activeOrAll;

    // `?q=` filters the uncapped RPC set by name/slug — projects already bypass
    // the cockpit_data cache, but the quick-search box still needs a needle.
    const visible = q ? filterProjectsByQuery(byType, q) : byType;

    const paged = limit === null ? visible.slice(offset) : visible.slice(offset, offset + limit);
    // Label deal/campaign pills on project cards (ids alone → generic chip text).
    const projects = await enrichProjectLookups(auth.sb, paged);

    return jsonOk({
      ok: true,
      projects,
      total: visible.length,
      returned: projects.length,
      limit,
      offset,
      hidden_inactive: hiddenInactive,
      include_inactive: includeInactive,
      ...(q ? { q, search: true } : {}),
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
