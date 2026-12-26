/** Types + thin RPC wrappers for permission sets (docs/security/permission-sets.md). */

import type { SupabaseClient } from "@supabase/supabase-js";

type Sb = SupabaseClient;

function errMsg(error: { message?: string } | null, fallback: string): string {
  return error?.message || fallback;
}

export type PatScopeRow = {
  scope: string;
  status: string;
  group_label: string;
  description: string | null;
};

export type PermissionSet = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  status: string;
  /** 'set' = bundle of scopes; 'profile' = named bundle of sets (T#######). */
  kind?: "set" | "profile";
  /** For a profile, the live union of its included sets' scopes (display only). */
  scopes: string[];
  /** Profiles only: ids of the included (kind='set') sets. */
  include_set_ids?: string[];
  assigned_user_count?: number;
  created_at?: string;
  updated_at?: string;
};

export type UserPermissionSetsState = {
  users_enabled: boolean;
  user_id: string;
  set_ids: string[];
};

export async function listPatScopeRows(
  sb: Sb,
  includeRetired = false,
): Promise<PatScopeRow[]> {
  const { data, error } = await sb.rpc("pat_scopes_list", {
    p_include_retired: includeRetired,
  });
  if (error) throw new Error(errMsg(error, "pat_scopes_list failed"));
  return (data ?? []) as PatScopeRow[];
}

export async function listPermissionSets(
  sb: Sb,
  includeArchived = false,
): Promise<PermissionSet[]> {
  const { data, error } = await sb.rpc("permission_set_list", {
    p_include_archived: includeArchived,
  });
  if (error) throw new Error(errMsg(error, "permission_set_list failed"));
  const rows = (data ?? []) as PermissionSet[];
  return Array.isArray(rows) ? rows : [];
}

export async function upsertPermissionSet(
  sb: Sb,
  input: {
    slug: string;
    name: string;
    description?: string;
    scopes: string[];
    id?: string;
  },
): Promise<PermissionSet> {
  const { data, error } = await sb.rpc("permission_set_upsert", {
    p_slug: input.slug,
    p_name: input.name,
    p_description: input.description ?? null,
    p_scopes: input.scopes,
    p_id: input.id ?? null,
  });
  if (error) {
    throw new PermissionAdminError(
      errMsg(error, "permission_set_upsert failed"),
      error.code,
    );
  }
  return data as PermissionSet;
}

/** Create or update a PROFILE (a named bundle of sets; no direct scopes). App-admin only (42501). */
export async function upsertPermissionProfile(
  sb: Sb,
  input: {
    slug: string;
    name: string;
    description?: string;
    includeSetIds: string[];
    id?: string;
  },
): Promise<PermissionSet> {
  const { data, error } = await sb.rpc("permission_profile_upsert", {
    p_slug: input.slug,
    p_name: input.name,
    p_description: input.description ?? null,
    p_include_set_ids: input.includeSetIds,
    p_id: input.id ?? null,
  });
  if (error) {
    throw new PermissionAdminError(
      errMsg(error, "permission_profile_upsert failed"),
      error.code,
    );
  }
  return data as PermissionSet;
}

/** Copy a profile's bundle under a new slug/name. App-admin only (42501). */
export async function clonePermissionProfile(
  sb: Sb,
  sourceId: string,
  slug: string,
  name: string,
): Promise<PermissionSet> {
  const { data, error } = await sb.rpc("permission_profile_clone", {
    p_source_id: sourceId,
    p_slug: slug,
    p_name: name,
  });
  if (error) {
    throw new PermissionAdminError(
      errMsg(error, "permission_profile_clone failed"),
      error.code,
    );
  }
  return data as PermissionSet;
}

/** Additively assign a profile to a user (invite flow). App-admin only (42501). */
export async function grantPermissionProfileToUser(
  sb: Sb,
  userId: string,
  profileId: string,
): Promise<void> {
  const { error } = await sb.rpc("permission_profile_grant", {
    p_user_id: userId,
    p_profile_id: profileId,
  });
  if (error) {
    throw new PermissionAdminError(
      errMsg(error, "permission_profile_grant failed"),
      error.code,
    );
  }
}

export async function archivePermissionSet(sb: Sb, id: string): Promise<void> {
  const { error } = await sb.rpc("permission_set_archive", { p_id: id });
  if (error) {
    throw new PermissionAdminError(
      errMsg(error, "permission_set_archive failed"),
      error.code,
    );
  }
}

export async function listUserPermissionSets(
  sb: Sb,
): Promise<UserPermissionSetsState> {
  const { data, error } = await sb.rpc("user_permission_set_list");
  if (error) throw new Error(errMsg(error, "user_permission_set_list failed"));
  const row = data as UserPermissionSetsState;
  return {
    users_enabled: Boolean(row?.users_enabled),
    user_id: String(row?.user_id ?? ""),
    set_ids: Array.isArray(row?.set_ids)
      ? row.set_ids.map(String)
      : [],
  };
}

export async function setApiTokenPermissionSets(
  sb: Sb,
  tokenId: string,
  setIds: string[],
): Promise<string[]> {
  const { data, error } = await sb.rpc("api_token_set_permission_sets", {
    p_id: tokenId,
    p_set_ids: setIds,
  });
  if (error) {
    throw new Error(errMsg(error, "api_token_set_permission_sets failed"));
  }
  return (data ?? []) as string[];
}

/* ---- User grants + effective-scopes admin (2026-09-23 permission-profiles
   design, §2/§4/Phase 3) — reads/writes permission_admin_overview /
   permission_admin_grant / permission_admin_revoke. Session-JWT RPCs, gated
   server-side to app-session admins (app_admin_bypass()); a non-admin caller
   gets a 42501 error, surfaced as-is by the route (see requireAppAdmin). */

export type PermissionAdminUserSet = {
  set_id: string;
  slug: string;
  name: string;
  kind?: "set" | "profile";
};

export type PermissionAdminUser = {
  user_id: string;
  email: string | null;
  is_admin_sentinel: boolean;
  sets: PermissionAdminUserSet[];
  effective_scopes: string[];
};

export type PermissionAdminSet = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  status: string;
  kind?: "set" | "profile";
  scope_count: number;
};

export type PermissionAdminOverview = {
  users: PermissionAdminUser[];
  sets: PermissionAdminSet[];
};

/** RPC error with the Postgres error code preserved (42501 = admin-gate refusal;
 *  used by every admin-gated set-management RPC — grant/revoke/overview here,
 *  plus permission_set_upsert / permission_set_archive above, which the
 *  2026-09-23 hardening migration also gates on app_admin_bypass()). */
export class PermissionAdminError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "PermissionAdminError";
    this.code = code;
  }
}

export async function getPermissionAdminOverview(
  sb: Sb,
): Promise<PermissionAdminOverview> {
  const { data, error } = await sb.rpc("permission_admin_overview");
  if (error) {
    throw new PermissionAdminError(
      errMsg(error, "permission_admin_overview failed"),
      error.code,
    );
  }
  const row = (data ?? {}) as Partial<PermissionAdminOverview>;
  return {
    users: Array.isArray(row.users) ? row.users : [],
    sets: Array.isArray(row.sets) ? row.sets : [],
  };
}

export async function grantPermissionSetToUser(
  sb: Sb,
  userId: string,
  setId: string,
): Promise<void> {
  const { error } = await sb.rpc("permission_admin_grant", {
    p_user_id: userId,
    p_set_id: setId,
  });
  if (error) {
    throw new PermissionAdminError(
      errMsg(error, "permission_admin_grant failed"),
      error.code,
    );
  }
}

export async function revokePermissionSetFromUser(
  sb: Sb,
  userId: string,
  setId: string,
): Promise<void> {
  const { error } = await sb.rpc("permission_admin_revoke", {
    p_user_id: userId,
    p_set_id: setId,
  });
  if (error) {
    throw new PermissionAdminError(
      errMsg(error, "permission_admin_revoke failed"),
      error.code,
    );
  }
}

/* ---- Per-user audit trail (T#######) — permission_admin_audit, gated on
   app_admin_bypass(); 42501 preserved on PermissionAdminError. */

export type PermissionAuditGrant = {
  id: string;
  action: "grant" | "revoke";
  at: string;
  set_id: string;
  set_slug: string | null;
  set_name: string | null;
  actor_user_id: string | null;
  actor_email: string | null;
};

export type PermissionAuditInvite = {
  id: string;
  email: string;
  role: string;
  outcome: string;
  detail: string | null;
  at: string;
};

export type PermissionAdminAudit = {
  grants: PermissionAuditGrant[];
  invites: PermissionAuditInvite[];
};

export async function getPermissionAdminAudit(
  sb: Sb,
  userId: string,
): Promise<PermissionAdminAudit> {
  const { data, error } = await sb.rpc("permission_admin_audit", {
    p_user_id: userId,
    p_limit: 50,
  });
  if (error) {
    throw new PermissionAdminError(
      errMsg(error, "permission_admin_audit failed"),
      error.code,
    );
  }
  const row = (data ?? {}) as Partial<PermissionAdminAudit>;
  return {
    grants: Array.isArray(row.grants) ? row.grants : [],
    invites: Array.isArray(row.invites) ? row.invites : [],
  };
}
