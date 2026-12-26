"use client";

import { useEffect, useRef, useState } from "react";
import {
  DrawerRefreshButton,
  useDrawerRefresh,
} from "@/components/ui/DrawerRefresh";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { apiGet } from "@/lib/api/client";
import type {
  PermissionAdminAudit,
  PermissionAdminSet,
  PermissionAdminUser,
} from "@/lib/permissionSets";

function lockPageScroll() {
  document.body.style.overflow = "hidden";
  const body = document.querySelector(".app-body");
  if (body instanceof HTMLElement) body.dataset.scrollLock = "1";
}

function unlockPageScroll() {
  document.body.style.overflow = "";
  const body = document.querySelector(".app-body");
  if (body instanceof HTMLElement) delete body.dataset.scrollLock;
}

/**
 * User grants detail panel — reuses the shared .drawer chrome (matches
 * EntityDrawer / JobDetailDrawer) as a standalone slide-over, since there is
 * no `users` entry in EntityDrawer's NON_ENTITY_TABLES yet (per the
 * cb-cockpit-datatable skill: "the shared entity/user drawer if one exists —
 * otherwise an inline detail panel").
 */
export function UserGrantsDrawer({
  user,
  sets,
  busy,
  error,
  onClose,
  onGrant,
  onRevoke,
  onRefresh,
}: {
  user: PermissionAdminUser | null;
  sets: PermissionAdminSet[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onGrant: (setId: string) => void;
  onRevoke: (setId: string) => void;
  /** Reloads the parent list the drawer reads its user + sets from. */
  onRefresh?: () => void | Promise<void>;
}) {
  const { refreshing, refresh } = useDrawerRefresh({ onRefresh });
  const [grantSetId, setGrantSetId] = useState("");
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [audit, setAudit] = useState<PermissionAdminAudit | null>(null);
  const [auditErr, setAuditErr] = useState<string | null>(null);
  const grantCount = user?.sets.length ?? 0;

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setAudit(null);
    setAuditErr(null);
    apiGet<PermissionAdminAudit>(
      `/cockpit/api/permission-sets/admin/audit?userId=${encodeURIComponent(user.user_id)}`,
    )
      .then((a) => {
        if (!cancelled) setAudit(a);
      })
      .catch((e) => {
        if (!cancelled) setAuditErr(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
    // grantCount: refetch after a grant/revoke changes the user's held sets.
  }, [user?.user_id, grantCount]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setGrantSetId("");
  }, [user?.user_id]);

  useEffect(() => {
    if (!user) {
      unlockPageScroll();
      return;
    }
    lockPageScroll();
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") onCloseRef.current();
    }
    document.addEventListener("keydown", onKey);
    return () => {
      unlockPageScroll();
      document.removeEventListener("keydown", onKey);
    };
  }, [user]);

  if (!user) return null;

  const heldIds = new Set(user.sets.map((s) => s.set_id));
  const grantable = sets.filter(
    (s) => s.status === "active" && !heldIds.has(s.id),
  );

  return (
    <>
      <button
        type="button"
        className="drawer-backdrop open"
        aria-label="Close user grants panel"
        onClick={onClose}
      />
      <aside
        className="drawer open"
        aria-label={`Grants for ${user.email || user.user_id}`}
      >
        <div className="drawer-head">
          <div className="drawer-chrome">
            <span className="drawer-chrome-spacer" aria-hidden="true" />
            <DrawerRefreshButton
              refreshing={refreshing || busy}
              onRefresh={(from) => void refresh(from)}
            />
            <button
              type="button"
              className="btn btn-ghost drawer-close"
              onClick={onClose}
              aria-label="Close drawer"
              title="Close"
            >
              ✕
            </button>
          </div>
          <h2>{user.email || user.user_id}</h2>
          <p className="drawer-meta">
            {user.is_admin_sentinel ? (
              <span className="chip chip-warn" title="UI-only bypass; carries no scopes">
                admin
              </span>
            ) : null}{" "}
            {user.effective_scopes.length} effective scope
            {user.effective_scopes.length === 1 ? "" : "s"}
          </p>
        </div>

        {error ? <div className="error">{error}</div> : null}

        <div className="drawer-body">
          <dl className="drawer-dl">
            <div className="drawer-row">
              <dt>Sets held</dt>
              <dd>
                {user.sets.length === 0 ? (
                  <span className="settings-hint">none</span>
                ) : (
                  <div className="scope-grid">
                    {user.sets.map((s) => (
                      <SetRow
                        key={s.set_id}
                        set={s}
                        busy={busy}
                        onRevoke={() => onRevoke(s.set_id)}
                      />
                    ))}
                  </div>
                )}
              </dd>
            </div>

            <div className="drawer-row">
              <dt>Grant a set</dt>
              <dd>
                <div className="settings-row">
                  <select
                    aria-label="Set to grant"
                    value={grantSetId}
                    onChange={(e) => setGrantSetId(e.target.value)}
                    disabled={busy || grantable.length === 0}
                  >
                    <option value="">
                      {grantable.length === 0 ? "no more sets to grant" : "choose a set…"}
                    </option>
                    {grantable.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {s.slug === "admin" ? " (UI-only bypass — no scopes)" : ""}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || !grantSetId}
                    onClick={() => {
                      if (grantSetId) onGrant(grantSetId);
                    }}
                  >
                    Grant
                  </button>
                </div>
                {grantSetId &&
                sets.find((s) => s.id === grantSetId)?.slug === "admin" ? (
                  <p className="settings-hint" title="Fires only through the Cockpit app session — never over MCP or a PAT.">
                    Admin is a UI-only bypass carrying no scopes of its own —
                    it does not widen what MCP tools or a token can call.
                  </p>
                ) : null}
              </dd>
            </div>

            <div className="drawer-row">
              <dt>Effective scopes</dt>
              <dd>
                <p className="settings-hint">
                  What MCP and RLS enforce for this user right now (floor ∪
                  granted-set scopes).
                </p>
                {user.effective_scopes.length === 0 ? (
                  <span className="settings-hint">none</span>
                ) : (
                  <div className="scope-grid">
                    <div className="scope-group">
                      {user.effective_scopes.map((s) => (
                        <span key={s} className="chip" title={s}>
                          {s}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </dd>
            </div>

            <div className="drawer-row" data-testid="user-audit-trail">
              <dt>Audit trail</dt>
              <dd>
                {auditErr ? (
                  <span className="settings-hint">{auditErr}</span>
                ) : !audit ? (
                  <span className="settings-hint">loading…</span>
                ) : audit.grants.length === 0 && audit.invites.length === 0 ? (
                  <span className="settings-hint">no recorded events</span>
                ) : (
                  <ul className="settings-hint">
                    {audit.invites.map((i) => (
                      <li key={i.id}>
                        {new Date(i.at).toLocaleString()} — invite {i.outcome} ({i.role})
                        {i.detail ? ` — ${i.detail}` : ""}
                      </li>
                    ))}
                    {audit.grants.map((g) => (
                      <li key={g.id}>
                        {new Date(g.at).toLocaleString()} — {g.action}{" "}
                        {g.set_name || g.set_slug || g.set_id} by{" "}
                        {g.actor_email || g.actor_user_id || "migration"}
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </div>
          </dl>
        </div>
      </aside>
    </>
  );
}

function SetRow({
  set,
  busy,
  onRevoke,
}: {
  set: { set_id: string; slug: string; name: string };
  busy: boolean;
  onRevoke: () => void;
}) {
  const drawer = useEntityDrawerOptional();
  return (
    <div className="settings-row">
      {drawer ? (
        <span
          className="entity-chip entity-chip-open"
          role="button"
          tabIndex={0}
          title={`Open permission set ${set.slug}`}
          onClick={() => drawer.openEntity("permission_sets", set.set_id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              drawer.openEntity("permission_sets", set.set_id);
            }
          }}
        >
          <span className="etype">set</span>
          <span>{set.name}</span>
        </span>
      ) : (
        <span className="entity-chip">
          <span className="etype">set</span>
          <span>{set.name}</span>
        </span>
      )}
      <button
        type="button"
        className="btn btn-bad"
        disabled={busy}
        onClick={() => {
          if (window.confirm(`Revoke "${set.name}" from this user?`)) onRevoke();
        }}
      >
        Revoke
      </button>
    </div>
  );
}
