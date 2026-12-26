"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import type {
  PermissionAdminOverview,
  PermissionAdminSet,
  PermissionAdminUser,
} from "@/lib/permissionSets";
import { UserGrantsDrawer } from "@/components/settings/UserGrantsDrawer";

const COLUMNS = [
  { key: "user", label: "User" },
  { key: "admin", label: "Admin" },
  { key: "sets", label: "Sets held" },
  { key: "scopes", label: "Effective scopes" },
  { key: "actions", label: "" },
];

type AdminResponse = { ok: true } & PermissionAdminOverview;

/**
 * User grants + effective-scopes management (2026-09-23 permission-profiles
 * design, §2 UI consumer / Rollout Phase 3). Reads/writes
 * permission_admin_overview / permission_admin_grant / permission_admin_revoke
 * via /cockpit/api/permission-sets/admin — the same session-JWT + RPC pattern
 * as the permission-sets CRUD panel above.
 */
export function UserGrantsSettings() {
  const [users, setUsers] = useState<PermissionAdminUser[]>([]);
  const [sets, setSets] = useState<PermissionAdminSet[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<AdminResponse>(
        "/cockpit/api/permission-sets/admin",
      );
      setUsers(res.users || []);
      setSets(res.sets || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return users;
    return users.filter((u) =>
      (u.email || u.user_id).toLowerCase().includes(needle),
    );
  }, [users, q]);

  const selectedUser = useMemo(
    () => users.find((u) => u.user_id === selectedUserId) || null,
    [users, selectedUserId],
  );

  function openUser(userId: string) {
    setDrawerError(null);
    setSelectedUserId(userId);
  }

  async function mutate(op: "grant" | "revoke", userId: string, setId: string) {
    setBusy(true);
    setDrawerError(null);
    setError(null);
    setOk(null);
    try {
      const res = await apiSend<AdminResponse>(
        "/cockpit/api/permission-sets/admin",
        "POST",
        { op, userId, setId },
      );
      setUsers(res.users || []);
      setSets(res.sets || []);
      setOk(
        op === "grant"
          ? "Set granted — effective immediately."
          : "Set revoked — effective immediately.",
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setDrawerError(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="settings-card">
        <div className="panel-head">
          <div>
            <h2>Users &amp; grants</h2>
            <p>
              Per-user permission-set grants + the effective scopes MCP and
              RLS resolve from them right now (
              <code>permission_admin_overview</code>). Revocation is instant —
              no caching, no re-issue needed.
            </p>
          </div>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void load()}
          >
            Refresh
          </button>
        </div>

        {error ? <div className="error">{error}</div> : null}
        {ok ? <div className="flash-ok">{ok}</div> : null}

        <div className="settings-row" style={{ marginBottom: "0.75rem" }}>
          <div className="form-field">
            <label htmlFor="ug-q">Search</label>
            <input
              id="ug-q"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="email…"
            />
          </div>
        </div>

        {!loaded ? (
          <div className="empty">Loading…</div>
        ) : (
          <DataTable
            columns={COLUMNS}
            empty={
              error
                ? "Could not load users — admin access required."
                : "No users found."
            }
          >
            {filtered.length === 0
              ? undefined
              : filtered.map((u) => (
                  <tr
                    key={u.user_id}
                    className="row-clickable"
                    onClick={() => openUser(u.user_id)}
                  >
                    <td>
                      <NameButton onOpen={() => openUser(u.user_id)}>
                        {u.email || u.user_id}
                      </NameButton>
                    </td>
                    <td>
                      {u.is_admin_sentinel ? (
                        <span
                          className="chip chip-warn"
                          title="UI-only bypass; carries no scopes"
                        >
                          admin
                        </span>
                      ) : (
                        <span className="settings-hint">—</span>
                      )}
                    </td>
                    <td className="td-scopes">
                      {u.sets.length === 0 ? (
                        <span className="settings-hint">none</span>
                      ) : (
                        u.sets.map((s) => (
                          <span key={s.set_id} className="chip" style={{ marginRight: 4 }}>
                            {s.name}
                          </span>
                        ))
                      )}
                    </td>
                    <td>{u.effective_scopes.length}</td>
                    <td className="td-actions">
                      <RowActions
                        primaryLabel="Manage"
                        onPrimary={() => openUser(u.user_id)}
                      />
                    </td>
                  </tr>
                ))}
          </DataTable>
        )}
      </section>

      <UserGrantsDrawer
        user={selectedUser}
        sets={sets}
        busy={busy}
        error={drawerError}
        onClose={() => setSelectedUserId(null)}
        onRefresh={load}
        onGrant={(setId) => {
          if (selectedUser) void mutate("grant", selectedUser.user_id, setId);
        }}
        onRevoke={(setId) => {
          if (selectedUser) void mutate("revoke", selectedUser.user_id, setId);
        }}
      />
    </>
  );
}
