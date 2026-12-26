import type { SupabaseClient } from "@supabase/supabase-js";

type Sb = SupabaseClient;

/**
 * Replace a single CRM task_links row (account|contact|deal|campaign).
 * null linkId clears the link for that type.
 */
export async function replaceTaskLink(
  sb: Sb,
  taskId: string,
  linkType: "account" | "contact" | "deal" | "campaign",
  linkId: string | null,
): Promise<void> {
  const { error: delErr } = await sb
    .from("task_links")
    .delete()
    .eq("task_id", taskId)
    .eq("link_type", linkType);
  if (delErr) throw new Error(delErr.message);
  if (!linkId) return;
  const { error: insErr } = await sb.from("task_links").insert({
    task_id: taskId,
    link_type: linkType,
    link_id: linkId,
  });
  if (insErr) throw new Error(insErr.message);
}

export type ProjectCrmFks = {
  account_id: string | null;
  client_account_id: string | null;
  deal_id: string | null;
};

/** Load the CRM FKs a task should inherit when its project changes. */
export async function loadProjectCrmFks(
  sb: Sb,
  projectId: string,
): Promise<ProjectCrmFks | null> {
  const { data, error } = await sb
    .from("projects")
    .select("account_id, client_account_id, deal_id")
    .eq("id", projectId)
    .maybeSingle<ProjectCrmFks>();
  if (error) throw new Error(error.message);
  return data ?? null;
}

/**
 * Account for task_links: prefer run-for client, else served/linked account.
 */
export function projectAccountForTask(p: ProjectCrmFks): string | null {
  return p.client_account_id || p.account_id || null;
}

/**
 * When a task's project_id changes, sync account + deal task_links from the
 * project. Explicit overrides (from the same PATCH) win when provided.
 */
export async function syncTaskLinksFromProject(
  sb: Sb,
  taskId: string,
  projectId: string,
  overrides: {
    accountId?: string | null;
    dealId?: string | null;
  } = {},
): Promise<{ account_id: string | null; deal_id: string | null }> {
  const project = await loadProjectCrmFks(sb, projectId);
  if (!project) {
    throw new Error(`project ${projectId} not found`);
  }
  const accountId =
    overrides.accountId !== undefined
      ? overrides.accountId
      : projectAccountForTask(project);
  const dealId =
    overrides.dealId !== undefined ? overrides.dealId : project.deal_id || null;

  await replaceTaskLink(sb, taskId, "account", accountId);
  await replaceTaskLink(sb, taskId, "deal", dealId);
  return { account_id: accountId, deal_id: dealId };
}
