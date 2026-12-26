/**
 * Load open tasks / pending approvals / open comments linked to any entity
 * (account, contact, deal, wiki_meeting_brief, …) — plus the full (non-
 * cancelled) task history in `allTasks`, for the drawer's Tasks related-list
 * tab, which is a browse-everything list, not a needs-attention footer.
 *
 * Links:
 * - tasks via task_links (link_type + link_id)
 * - comments via comment_links (related_type + related_id)
 * - approvals via approval_task_links on those tasks
 * - CRM approvals via item_snapshot (scorecard / merge_proposal)
 * - wiki approvals via source path / entity slug (optional wikiPath on ref)
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type RelatedWorkTask = {
  id: string;
  title: string;
  status: string;
  /** The task's own project (tasks.project_id) — used to derive a Projects
   * tab entry even when the project itself has no account/contact FK (e.g.
   * a personal/desk task on a project like "Home"). */
  project_id?: string | null;
};

export type RelatedWorkComment = {
  id: string;
  body: string;
  status: string;
};

export type RelatedWorkApproval = {
  id: string;
  title: string;
  item_type: string;
  status: string;
};

export type RelatedWorkActivity = {
  id: string;
  type: string;
  summary: string;
  occurred_at: string | null;
};

export type RelatedWork = {
  /** Open only (backlog/todo/doing/qa/review/stuck) — the "needs attention" footer set. */
  tasks: RelatedWorkTask[];
  comments: RelatedWorkComment[];
  approvals: RelatedWorkApproval[];
  /** Recent linked emails/meetings (timeline cards). */
  activities?: RelatedWorkActivity[];
  /** Every linked task regardless of status (excl. cancelled) — the
   * Salesforce-style related-list "Tasks" tab reads this, not `tasks`, so a
   * closed/done task linked via task_links still shows on the drawer. */
  allTasks?: RelatedWorkTask[];
};

export type RelatedWorkRef = {
  type: string;
  id: string;
  /** Repo-relative wiki path for wiki-sourced approval matching. */
  wikiPath?: string | null;
};

export const EMPTY_RELATED_WORK: RelatedWork = {
  tasks: [],
  comments: [],
  approvals: [],
  activities: [],
  allTasks: [],
};

export function relatedWorkKey(type: string, id: string): string {
  return `${String(type || "").toLowerCase()}:${id}`;
}

export function relatedWorkHasItems(work?: RelatedWork | null): boolean {
  if (!work) return false;
  return (
    work.tasks.length > 0 ||
    work.comments.length > 0 ||
    work.approvals.length > 0 ||
    (work.activities?.length || 0) > 0
  );
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function truncate(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  return `${t.slice(0, n - 1)}…`;
}

function pushUnique<T extends { id: string }>(arr: T[], row: T): void {
  if (arr.some((x) => x.id === row.id)) return;
  arr.push(row);
}

/** Normalize plural table names → singular link types used by QuickCreate. */
export function singularLinkType(raw: string): string {
  const t = String(raw || "").toLowerCase();
  const map: Record<string, string> = {
    accounts: "account",
    contacts: "contact",
    deals: "deal",
    projects: "project",
    campaigns: "campaign",
    territories: "territory",
    campaign_members: "campaign_member",
    sdr_prospects: "sdr_prospect",
    meeting_notes: "meeting_note",
    wiki_meeting_briefs: "wiki_meeting_brief",
  };
  return map[t] || t.replace(/s$/, "") || t;
}

/** Pull meeting/brief/entity wiki paths from markdown / free text. */
function extractWikiPaths(text: string | null | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  // Rec log Source uses `../briefs/foo.md` (not (internal design doc)…).
  const re =
    /(?:\.\.\/)*(?:agent-outputs\/)?(briefs|meeting-minutes|architecture|entities\/(?:accounts|contacts|deals|projects|campaigns|territories))\/([a-z0-9][a-z0-9/_-]*)\.md/gi;
  for (const m of text.matchAll(re)) {
    const folder = m[1]?.toLowerCase();
    const slug = m[2];
    if (!folder || !slug) continue;
    let path = `${folder}/${slug}.md`;
    if (folder === "briefs" || folder === "architecture") {
      path = `(internal design doc)${path}`;
    }
    out.push(path);
  }
  return out;
}

function slugFromWikiPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const base = path.split("/").pop() || path;
  const slug = base.replace(/\.md$/i, "").split("#")[0]?.trim().toLowerCase();
  return slug || null;
}

/**
 * Batch-load related open work for many refs. Returns map keyed by type:id.
 * Best-effort — never throws.
 */
export async function loadRelatedWork(
  sb: SupabaseClient,
  refs: RelatedWorkRef[],
): Promise<Map<string, RelatedWork>> {
  const out = new Map<string, RelatedWork>();
  if (!refs.length) return out;

  const normalized: Array<{ key: string; type: string; id: string; wikiPath: string | null }> =
    [];
  const seenKeys = new Set<string>();
  for (const r of refs) {
    const id = str(r.id);
    const type = singularLinkType(r.type || "");
    if (!id || !type) continue;
    const key = relatedWorkKey(type, id);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const wikiPath = str(r.wikiPath)?.split("#")[0] || null;
    normalized.push({ key, type, id, wikiPath });
    out.set(key, { tasks: [], comments: [], approvals: [], allTasks: [] });
  }
  if (!normalized.length) return out;

  const ids = [...new Set(normalized.map((r) => r.id))];
  const types = [...new Set(normalized.map((r) => r.type))];
  const idToKeys = new Map<string, string[]>();
  const pathToKeys = new Map<string, string[]>();
  const slugToKeys = new Map<string, string[]>();

  for (const r of normalized) {
    const byId = idToKeys.get(r.id) || [];
    byId.push(r.key);
    idToKeys.set(r.id, byId);
    if (r.wikiPath) {
      const list = pathToKeys.get(r.wikiPath) || [];
      list.push(r.key);
      pathToKeys.set(r.wikiPath, list);
      const slug = slugFromWikiPath(r.wikiPath);
      if (slug) {
        const sl = slugToKeys.get(slug) || [];
        sl.push(r.key);
        slugToKeys.set(slug, sl);
      }
    }
  }

  try {
    // --- open tasks ---
    const { data: taskLinks, error: tlErr } = await sb
      .from("task_links")
      .select("task_id,link_id,link_type")
      .in("link_id", ids);
    if (tlErr) console.error("relatedWork.task_links", tlErr.message);

    const typeSet = new Set(types);
    const matchedTaskLinks = (taskLinks || []).filter((l) => {
      const lid = str(l.link_id);
      const lt = singularLinkType(str(l.link_type) || "");
      if (!lid || !idToKeys.has(lid)) return false;
      // Prefer type match; still accept if link_type empty/unknown but id unique to one ref type
      if (lt && typeSet.has(lt)) {
        return normalized.some((r) => r.id === lid && r.type === lt);
      }
      return true;
    });

    const taskIds = [
      ...new Set(
        matchedTaskLinks.map((r) => String(r.task_id)).filter(Boolean),
      ),
    ];
    // "Open" = needs-attention (the footer/badge set). `allTasks` below
    // carries every non-cancelled status so a closed/done task linked via
    // task_links still shows on the drawer's Tasks related-list tab — see
    // T####### (contact/account drawer QA: a `done` sample task must show).
    const OPEN_TASK_STATUSES = new Set(["backlog", "todo", "doing", "qa", "review", "stuck"]);
    const taskById = new Map<string, RelatedWorkTask>();
    if (taskIds.length) {
      const { data: tasks, error: tErr } = await sb
        .from("tasks")
        .select("id,title,status,project_id")
        .in("id", taskIds)
        .neq("status", "cancelled")
        .order("updated_at", { ascending: false })
        // Defensive bound — `taskIds` is already scoped to real task_links
        // rows for the requested ref(s), but dropping the open-only status
        // filter means a very long-lived, heavily-tasked entity could pull a
        // large history; cap rather than let one entity's row count grow
        // unbounded in a shared batch call (deckContext.ts).
        .limit(500);
      if (tErr) console.error("relatedWork.tasks", tErr.message);
      for (const t of tasks || []) {
        const id = str(t.id);
        if (!id) continue;
        taskById.set(id, {
          id,
          title: str(t.title) || "task",
          status: str(t.status) || "unknown",
          project_id: str(t.project_id),
        });
      }
    }

    const taskToKeys = new Map<string, string[]>();
    for (const link of matchedTaskLinks) {
      const task = taskById.get(String(link.task_id));
      const linkId = str(link.link_id);
      const linkType = singularLinkType(str(link.link_type) || "");
      if (!task || !linkId) continue;
      const keys = normalized
        .filter(
          (r) =>
            r.id === linkId &&
            (!linkType || r.type === linkType || !typeSet.has(linkType)),
        )
        .map((r) => r.key);
      const fallback = idToKeys.get(linkId) || [];
      const useKeys = keys.length ? keys : fallback;
      for (const key of useKeys) {
        const bucket = out.get(key);
        if (!bucket) continue;
        pushUnique(bucket.allTasks || (bucket.allTasks = []), task);
        if (OPEN_TASK_STATUSES.has(task.status)) {
          pushUnique(bucket.tasks, task);
        }
      }
      const tKeys = taskToKeys.get(task.id) || [];
      for (const k of useKeys) {
        if (!tKeys.includes(k)) tKeys.push(k);
      }
      taskToKeys.set(task.id, tKeys);
    }

    // --- open comments ---
    const { data: commentLinks, error: clErr } = await sb
      .from("comment_links")
      .select("comment_id,related_id,related_type")
      .in("related_id", ids);
    if (clErr) console.error("relatedWork.comment_links", clErr.message);

    const matchedCommentLinks = (commentLinks || []).filter((l) => {
      const rid = str(l.related_id);
      if (!rid || !idToKeys.has(rid)) return false;
      const rt = singularLinkType(str(l.related_type) || "");
      if (rt && typeSet.has(rt)) {
        return normalized.some((r) => r.id === rid && r.type === rt);
      }
      return true;
    });

    const commentIds = [
      ...new Set(
        matchedCommentLinks.map((r) => String(r.comment_id)).filter(Boolean),
      ),
    ];
    const commentById = new Map<string, RelatedWorkComment>();
    if (commentIds.length) {
      const { data: comments, error: cErr } = await sb
        .from("comments")
        .select("id,body,status")
        .in("id", commentIds)
        .in("status", ["unread", "acknowledged"]);
      if (cErr) console.error("relatedWork.comments", cErr.message);
      for (const c of comments || []) {
        const id = str(c.id);
        if (!id) continue;
        commentById.set(id, {
          id,
          body: truncate(str(c.body) || "comment", 120),
          status: str(c.status) || "unknown",
        });
      }
    }
    for (const link of matchedCommentLinks) {
      const comment = commentById.get(String(link.comment_id));
      const relatedId = str(link.related_id);
      const relatedType = singularLinkType(str(link.related_type) || "");
      if (!comment || !relatedId) continue;
      const keys = normalized
        .filter(
          (r) =>
            r.id === relatedId &&
            (!relatedType ||
              r.type === relatedType ||
              !typeSet.has(relatedType)),
        )
        .map((r) => r.key);
      for (const key of keys.length ? keys : idToKeys.get(relatedId) || []) {
        const bucket = out.get(key);
        if (bucket) pushUnique(bucket.comments, comment);
      }
    }

    // --- approvals via linked open tasks ---
    if (taskIds.length) {
      const { data: apLinks, error: alErr } = await sb
        .from("approval_task_links")
        .select("approval_id,task_id")
        .in("task_id", taskIds);
      if (alErr) console.error("relatedWork.approval_task_links", alErr.message);

      const approvalIds = [
        ...new Set(
          (apLinks || []).map((r) => String(r.approval_id)).filter(Boolean),
        ),
      ];
      const approvalById = new Map<string, RelatedWorkApproval>();
      if (approvalIds.length) {
        const { data: approvals, error: aErr } = await sb
          .from("approvals")
          .select("id,title,item_type,status,item_snapshot")
          .in("id", approvalIds)
          .eq("status", "pending");
        if (aErr) console.error("relatedWork.approvals_via_tasks", aErr.message);
        for (const a of approvals || []) {
          const id = str(a.id);
          if (!id) continue;
          const snap = asRecord(a.item_snapshot);
          approvalById.set(id, {
            id,
            title: truncate(
              str(a.title) || str(snap.action) || str(a.item_type) || "approval",
              100,
            ),
            item_type: str(a.item_type) || "approval",
            status: str(a.status) || "pending",
          });
        }
      }
      for (const link of apLinks || []) {
        const ap = approvalById.get(String(link.approval_id));
        const keys = taskToKeys.get(String(link.task_id)) || [];
        if (!ap) continue;
        for (const key of keys) {
          const bucket = out.get(key);
          if (bucket) pushUnique(bucket.approvals, ap);
        }
      }
    }

    // --- CRM approvals (scorecard / merge) referencing these ids ---
    const contactIds = normalized.filter((r) => r.type === "contact").map((r) => r.id);
    const accountIds = normalized.filter((r) => r.type === "account").map((r) => r.id);
    if (contactIds.length || accountIds.length) {
      const { data: crmApprovals, error: crmErr } = await sb
        .from("approvals")
        .select("id,title,item_type,status,item_snapshot")
        .eq("status", "pending")
        .in("item_type", ["scorecard_action", "merge_proposal"])
        .order("created_at", { ascending: false })
        .limit(300);
      if (crmErr) console.error("relatedWork.crm_approvals", crmErr.message);

      const contactSet = new Set(contactIds);
      const accountSet = new Set(accountIds);

      for (const a of crmApprovals || []) {
        const id = str(a.id);
        if (!id) continue;
        const snap = asRecord(a.item_snapshot);
        const snapMeta = asRecord(snap.metadata);
        const hitKeys = new Set<string>();

        const accountId =
          str(snapMeta.account_id) || str(snap.account_id) || str(snapMeta.record_id);
        const contactId =
          str(snapMeta.contact_id) ||
          str(snap.contact_id) ||
          str(snap.new_contact_id);
        const recordTable = str(snapMeta.record_table) || str(snap.record_table);

        if (accountId && accountSet.has(accountId)) {
          for (const k of idToKeys.get(accountId) || []) {
            if (k.startsWith("account:")) hitKeys.add(k);
          }
        }
        if (contactId && contactSet.has(contactId)) {
          for (const k of idToKeys.get(contactId) || []) {
            if (k.startsWith("contact:")) hitKeys.add(k);
          }
        }
        // scorecard record_id on accounts when record_table=accounts
        if (
          recordTable === "accounts" &&
          str(snapMeta.record_id) &&
          accountSet.has(String(snapMeta.record_id))
        ) {
          for (const k of idToKeys.get(String(snapMeta.record_id)) || []) {
            if (k.startsWith("account:")) hitKeys.add(k);
          }
        }

        if (!hitKeys.size) continue;
        const row: RelatedWorkApproval = {
          id,
          title: truncate(
            str(a.title) ||
              str(snap.action) ||
              str(snap.new_contact_name) ||
              str(a.item_type) ||
              "approval",
            100,
          ),
          item_type: str(a.item_type) || "approval",
          status: str(a.status) || "pending",
        };
        for (const key of hitKeys) {
          const bucket = out.get(key);
          if (bucket) pushUnique(bucket.approvals, row);
        }
      }
    }

    // --- wiki approvals by source path / entity slug ---
    if (pathToKeys.size || slugToKeys.size) {
      const { data: wikiApprovals, error: waErr } = await sb
        .from("approvals")
        .select(
          "id,title,item_type,status,metadata,item_snapshot,wiki_source_path",
        )
        .eq("status", "pending")
        .like("item_type", "wiki_%")
        .order("created_at", { ascending: false })
        .limit(250);
      if (waErr) console.error("relatedWork.wiki_approvals", waErr.message);

      for (const a of wikiApprovals || []) {
        const id = str(a.id);
        if (!id) continue;
        const meta = asRecord(a.metadata);
        const snap = asRecord(a.item_snapshot);
        const blobs = [
          str(meta.source),
          str(snap.source),
          str(meta.brief_path),
          str(snap.brief_path),
          str(meta.meeting_path),
          str(snap.meeting_path),
          str(meta.source_path),
          str(snap.source_path),
          str(a.wiki_source_path),
          str(snap.heard_as),
          str(a.title),
        ];
        const pathLists = [
          meta.meeting_paths,
          snap.meeting_paths,
        ];
        for (const list of pathLists) {
          if (!Array.isArray(list)) continue;
          for (const item of list) {
            const p = str(item);
            if (p) blobs.push(p);
          }
        }
        const hitKeys = new Set<string>();
        for (const b of blobs) {
          for (const p of extractWikiPaths(b)) {
            for (const k of pathToKeys.get(p) || []) hitKeys.add(k);
          }
          if (
            b &&
            (b.startsWith("meeting-minutes/") ||
              b.startsWith("(internal design doc)") ||
              b.startsWith("entities/"))
          ) {
            const bare = b.split("#")[0] || b;
            for (const k of pathToKeys.get(bare) || []) hitKeys.add(k);
          }
        }
        // Direct activity id link from sync backfill (brief + RQ meetings).
        const briefActId = str(meta.brief_activity_id) || str(snap.brief_activity_id);
        if (briefActId) {
          for (const k of idToKeys.get(briefActId) || []) hitKeys.add(k);
        }
        const meetingActId =
          str(meta.meeting_activity_id) || str(snap.meeting_activity_id);
        if (meetingActId) {
          for (const k of idToKeys.get(meetingActId) || []) hitKeys.add(k);
        }
        for (const list of [
          meta.meeting_activity_ids,
          snap.meeting_activity_ids,
        ]) {
          if (!Array.isArray(list)) continue;
          for (const item of list) {
            const id = str(item);
            if (!id) continue;
            for (const k of idToKeys.get(id) || []) hitKeys.add(k);
          }
        }
        const entitySlug = str(meta.entity) || str(snap.entity);
        if (entitySlug) {
          for (const k of slugToKeys.get(entitySlug.toLowerCase()) || []) {
            hitKeys.add(k);
          }
        }
        if (!hitKeys.size) continue;
        const row: RelatedWorkApproval = {
          id,
          title: truncate(
            str(a.title) ||
              str(snap.commitment) ||
              str(snap.recommendation) ||
              str(a.item_type) ||
              "approval",
            100,
          ),
          item_type: str(a.item_type) || "approval",
          status: str(a.status) || "pending",
        };
        for (const key of hitKeys) {
          const bucket = out.get(key);
          if (bucket) pushUnique(bucket.approvals, row);
        }
      }
    }
  } catch (e) {
    console.error(
      "relatedWork.load",
      e instanceof Error ? e.message : e,
    );
  }

  return out;
}

/** Convenience: one ref → work (or empty). */
export async function loadRelatedWorkOne(
  sb: SupabaseClient,
  ref: RelatedWorkRef,
): Promise<RelatedWork> {
  const map = await loadRelatedWork(sb, [ref]);
  return (
    map.get(relatedWorkKey(singularLinkType(ref.type), ref.id)) ||
    EMPTY_RELATED_WORK
  );
}

/** Serialize Map → plain object for JSON APIs. */
export function relatedWorkMapToObject(
  map: Map<string, RelatedWork>,
): Record<string, RelatedWork> {
  const obj: Record<string, RelatedWork> = {};
  for (const [k, v] of map) obj[k] = v;
  return obj;
}
