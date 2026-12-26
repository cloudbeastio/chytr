"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { DataTable } from "@/components/ui/DataTable";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";

type Role = "owner" | "admin" | "member";

type Member = {
  user_id: string;
  email: string | null;
  role: Role;
  joined_at: string | null;
  invited_at: string | null;
  last_sign_in_at: string | null;
  confirmed: boolean;
  deactivated_at: string | null;
  is_install_owner: boolean;
  is_self: boolean;
};

type FailedInvite = {
  email: string;
  role: Role;
  error_code: string;
  error_message: string;
  attempted_at: string;
};

type ProfileOption = { id: string; slug: string; name: string };

/** One user's assigned profile ids, from the admin overview (kind='profile' only). */
type ProfileByUser = Record<string, string[]>;

type UsersResponse = {
  ok: true;
  workspace_id: string;
  caller_role: Role;
  members: Member[];
  failed_invites?: FailedInvite[];
  message?: string;
  warning?: string;
};

function failureBanner(rows: FailedInvite[] | undefined): string | null {
  if (!rows?.length) return null;
  return rows.map((f) => `${f.email} — ${f.error_message}`).join("\n");
}

const COLUMNS = [
  { key: "user", label: "User" },
  { key: "role", label: "Role" },
  { key: "profile", label: "Profile" },
  { key: "status", label: "Status" },
  { key: "last", label: "Last sign-in" },
  { key: "actions", label: "" },
];

function statusOf(m: Member): { label: string; cls: string } {
  if (m.deactivated_at) return { label: "Deactivated", cls: "chip chip-warn" };
  if (!m.confirmed) return { label: "Invited / unconfirmed", cls: "chip" };
  return { label: "Active", cls: "chip" };
}

/**
 * Users page (T#######): members of the caller's workspace. Invite, change
 * workspace role, deactivate / reactivate. Every action is authorized in SQL
 * (app-context session + workspace owner|admin); last-owner and install-owner
 * protection is a DB trigger, so errors shown here come from the DB.
 * A failed invite is stored server-side (failed_invites) and shown again
 * after reload. Per-user permission-set grants stay on Perm Sets.
 */
export function UsersSettings() {
  const [members, setMembers] = useState<Member[]>([]);
  const [failed, setFailed] = useState<FailedInvite[]>([]);
  const [callerRole, setCallerRole] = useState<Role | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [email, setEmail] = useState("");
  // Invite = member + a REQUIRED profile (the operator 2026-11-04). No "none" option, no role picker:
  // promote to admin/owner afterwards from the Role column.
  const [profiles, setProfiles] = useState<ProfileOption[]>([]);
  const [profileId, setProfileId] = useState("");
  const [profileByUser, setProfileByUser] = useState<ProfileByUser>({});

  const apply = (res: UsersResponse) => {
    setMembers(res.members || []);
    setFailed(res.failed_invites || []);
    setCallerRole(res.caller_role);
  };

  const load = useCallback(async (opts?: { preserveError?: boolean }) => {
    try {
      const res = await apiGet<UsersResponse>("/cockpit/api/users");
      apply(res);
      if (!opts?.preserveError) setError(failureBanner(res.failed_invites));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoaded(true);
    }
  }, []);

  const loadProfiles = useCallback(async () => {
    try {
      const res = await apiGet<{
        sets: { id: string; slug: string; name: string; kind?: string; status: string }[];
      }>("/cockpit/api/permission-sets");
      const list = (res.sets || [])
        .filter((p) => p.kind === "profile" && p.status === "active")
        .map((p) => ({ id: p.id, slug: p.slug, name: p.name }));
      setProfiles(list);
      setProfileId((cur) => (cur && list.some((p) => p.id === cur) ? cur : ""));
    } catch {
      setProfiles([]);
    }
    // Per-user profile chips: admin-only overview (403 for non-admins => no chips).
    try {
      const ov = await apiGet<{
        users: { user_id: string; sets: { set_id: string; kind?: string }[] }[];
      }>("/cockpit/api/permission-sets/admin");
      const map: ProfileByUser = {};
      for (const u of ov.users || []) {
        map[u.user_id] = (u.sets || []).filter((x) => x.kind === "profile").map((x) => x.set_id);
      }
      setProfileByUser(map);
    } catch {
      setProfileByUser({});
    }
  }, []);

  useEffect(() => {
    void load();
    void loadProfiles();
  }, [load, loadProfiles]);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("users");
  const { filterRows: relFilterRows } = relFilter;

  const filtered = useMemo(() => {
    // The reader's TABLE_SPEC.users keys a member by `user_id` — there is no `id`.
    const rows = relFilterRows(members, (m) => m.user_id);
    const needle = q.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((m) => (m.email || m.user_id).toLowerCase().includes(needle));
  }, [members, q, relFilterRows]);

  const filteredFailed = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return failed;
    return failed.filter((f) => f.email.toLowerCase().includes(needle));
  }, [failed, q]);

  const isOwner = callerRole === "owner";

  async function send(body: Record<string, string>) {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await apiSend<UsersResponse>("/cockpit/api/users", "POST", body);
      apply(res);
      setError(res.warning || failureBanner(res.failed_invites));
      if (res.message) setOk(res.message);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      // Re-read so the table shows the persisted failure without wiping
      // the message just set from this response.
      void load({ preserveError: true });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    const addr = email.trim();
    if (!addr) return;
    if (!profileId) {
      setError("Choose a profile for the new user.");
      return;
    }
    if (await send({ op: "invite", email: addr, profileId })) {
      setEmail("");
      void loadProfiles();
    }
  }

  // Change a member's profile: grant the new one first, then revoke the others, so a failure
  // midway never leaves the user with less than before (fail closed to member + prior grants).
  async function changeProfile(userId: string, nextId: string) {
    if (!nextId) return;
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const current = profileByUser[userId] || [];
      if (!current.includes(nextId)) {
        await apiSend("/cockpit/api/permission-sets/admin", "POST", {
          op: "grant",
          userId,
          setId: nextId,
        });
      }
      for (const old of current.filter((x) => x !== nextId)) {
        await apiSend("/cockpit/api/permission-sets/admin", "POST", {
          op: "revoke",
          userId,
          setId: old,
        });
      }
      setOk("Profile updated.");
      await loadProfiles();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void loadProfiles();
    } finally {
      setBusy(false);
    }
  }

  // Owner-role changes are owner-only (enforced in SQL too).
  function roleLocked(m: Member) {
    return Boolean(m.deactivated_at) || m.is_install_owner || (!isOwner && m.role === "owner");
  }

  return (
    <section className="settings-card">
      <div className="panel-head">
        <div>
          <h2>Users</h2>
          <p>
            Members of this workspace. Invite people as a member with a required
            profile, change their profile or workspace role, and deactivate access. Deactivating revokes the user&apos;s API keys
            and permission sets, then blocks sign-in. Per-user permission sets
            live on <Link href="/settings/permission-sets">Perm Sets</Link>.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            void load();
            void loadProfiles();
          }}
        >
          Refresh
        </button>
      </div>

      {error ? (
        <div className="error" style={{ whiteSpace: "pre-line" }}>
          {error}
        </div>
      ) : null}
      {ok ? <div className="flash-ok">{ok}</div> : null}

      {callerRole ? (
        <form className="settings-row" onSubmit={invite} style={{ marginBottom: "0.75rem" }}>
          <div className="form-field">
            <label htmlFor="usr-email">Invite by email</label>
            <input
              id="usr-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="user@example.com"
            />
          </div>
          <div className="form-field">
            <label htmlFor="usr-profile">Profile (required)</label>
            <select
              id="usr-profile"
              required
              value={profileId}
              onChange={(e) => setProfileId(e.target.value)}
            >
              <option value="" disabled>
                Choose a profile…
              </option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <div className="settings-hint" style={{ margin: 0 }}>
              New users join as members with this profile. Manage profiles on{" "}
              <Link href="/settings/permission-sets">Perm Sets</Link>.
            </div>
          </div>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || !email.trim() || !profileId}
          >
            Invite
          </button>
        </form>
      ) : null}

      <div className="settings-row" style={{ marginBottom: "0.75rem" }}>
        <div className="form-field">
          <label htmlFor="usr-q">Search</label>
          <input id="usr-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="email…" />
        </div>
      </div>

      <RelFilterBanner state={relFilter} shown={filtered.length} noun="Users" />

      {!loaded ? (
        <div className="empty">Loading…</div>
      ) : (
        <DataTable
          columns={COLUMNS}
          empty={
            error && !callerRole ? "Admin access required." : "No members found."
          }
        >
          {filtered.length === 0 && filteredFailed.length === 0
            ? undefined
            : [
                ...filteredFailed.map((f) => (
                  <tr key={`failed:${f.email}`}>
                    <td>
                      {f.email}
                      <div className="settings-hint" style={{ margin: 0 }}>
                        {f.error_message}
                      </div>
                    </td>
                    <td>
                      <select
                        aria-label={`Role for ${f.email}`}
                        value={f.role}
                        disabled
                      >
                        <option value="admin">Admin</option>
                        <option value="member">Member</option>
                        <option value="owner">Owner</option>
                      </select>
                    </td>
                    <td>
                      <span className="settings-hint">—</span>
                    </td>
                    <td>
                      <span className="chip chip-warn">Invite failed</span>
                    </td>
                    <td>
                      <span className="settings-hint">never</span>
                    </td>
                    <td className="td-actions">
                      <RowActions
                        primaryLabel="Retry"
                        onPrimary={() => {
                          if (!profileId) {
                            setError("Choose a profile in the invite form first, then retry.");
                            return;
                          }
                          void send({ op: "invite", email: f.email, profileId });
                        }}
                        more={[
                          {
                            label: "Dismiss",
                            danger: true,
                            onClick: () =>
                              void send({ op: "dismiss_invite_failure", email: f.email }),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                )),
                ...filtered.map((m) => {
                const st = statusOf(m);
                return (
                  <tr key={m.user_id}>
                    <td>
                      {m.email || m.user_id}
                      {m.is_install_owner ? (
                        <span className="chip" style={{ marginLeft: 6 }}>Owner</span>
                      ) : null}
                      {m.is_self ? <span className="settings-hint"> (you)</span> : null}
                    </td>
                    <td>
                      <select
                        aria-label={`Role for ${m.email || m.user_id}`}
                        value={m.role}
                        disabled={busy || roleLocked(m)}
                        onChange={(e) =>
                          void send({ op: "set_role", userId: m.user_id, role: e.target.value })
                        }
                      >
                        <option value="admin">Admin</option>
                        <option value="member">Member</option>
                        {isOwner || m.role === "owner" ? <option value="owner">Owner</option> : null}
                      </select>
                    </td>
                    <td>
                      <select
                        aria-label={`Profile for ${m.email || m.user_id}`}
                        value={(profileByUser[m.user_id] || [])[0] || ""}
                        disabled={busy || Boolean(m.deactivated_at) || profiles.length === 0}
                        onChange={(e) => void changeProfile(m.user_id, e.target.value)}
                      >
                        <option value="" disabled>
                          No profile
                        </option>
                        {profiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <span className={st.cls}>{st.label}</span>
                    </td>
                    <td>
                      {m.last_sign_in_at ? (
                        new Date(m.last_sign_in_at).toLocaleString()
                      ) : (
                        <span className="settings-hint">never</span>
                      )}
                    </td>
                    <td className="td-actions">
                      {m.is_install_owner || m.is_self ? null : m.deactivated_at ? (
                        <RowActions
                          primaryLabel="Reactivate"
                          onPrimary={() => void send({ op: "reactivate", userId: m.user_id })}
                        />
                      ) : (
                        <RowActions
                          primaryLabel="Deactivate"
                          onPrimary={() => {
                            if (
                              window.confirm(
                                `Deactivate ${m.email || m.user_id}? Their API keys are revoked, their permission sets removed, and they can no longer sign in.`,
                              )
                            ) {
                              void send({ op: "deactivate", userId: m.user_id });
                            }
                          }}
                        />
                      )}
                    </td>
                  </tr>
                );
              }),
              ]}
        </DataTable>
      )}
    </section>
  );
}
