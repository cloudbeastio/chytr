"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { Modal } from "@/components/Modal";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import type { ApiToken, IssuedApiToken, PatTtlPreset } from "@/lib/cbmain";
import type { PermissionSet } from "@/lib/permissionSets";
import {
  DEFAULT_PAT_SCOPES,
  groupPatScopes,
  groupPatScopesForEdit,
} from "@/lib/patScopes";
import Link from "next/link";

const ACTIVE_COLUMNS = [
  { key: "name", label: "Name" },
  { key: "prefix", label: "Prefix" },
  { key: "sets", label: "Sets" },
  { key: "scopes", label: "Effective scopes" },
  { key: "expires", label: "Expires" },
  { key: "actions", label: "" },
];

const REVOKED_COLUMNS = [
  { key: "name", label: "Name" },
  { key: "prefix", label: "Prefix" },
  { key: "scopes", label: "Scopes" },
  { key: "revoked", label: "Revoked" },
  { key: "actions", label: "" },
];

const TTL_OPTIONS: { value: PatTtlPreset; label: string }[] = [
  { value: "1h", label: "1 hour" },
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "forever", label: "Forever" },
];

function ScopeGrid({
  groups,
  selected,
  onToggle,
  idPrefix,
}: {
  groups: ReturnType<typeof groupPatScopes>;
  selected: Set<string>;
  onToggle: (scope: string) => void;
  idPrefix: string;
}) {
  return (
    <div className="scope-grid">
      {groups.map((g) => (
        <div key={g.label} className="scope-group">
          <div className="scope-group-label">{g.label}</div>
          {g.scopes.map((s) => {
            const id = `${idPrefix}_${s.replace(/:/g, "_")}`;
            return (
              <label key={s} className="scope-check" htmlFor={id}>
                <input
                  id={id}
                  type="checkbox"
                  checked={selected.has(s)}
                  onChange={() => onToggle(s)}
                />
                <span>{s}</span>
              </label>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function SetPicker({
  sets,
  selected,
  onToggle,
}: {
  sets: PermissionSet[];
  selected: Set<string>;
  onToggle: (id: string) => void;
}) {
  if (!sets.length) {
    return (
      <p className="settings-hint">
        No permission sets yet.{" "}
        <Link href="/settings/permission-sets">Create one</Link>.
      </p>
    );
  }
  return (
    <div className="set-picker">
      {sets.map((ps) => (
        <label key={ps.id} className="scope-check">
          <input
            type="checkbox"
            checked={selected.has(ps.id)}
            onChange={() => onToggle(ps.id)}
          />
          <span>
            <strong>{ps.name}</strong>{" "}
            <code className="set-slug">{ps.slug}</code>
            <span className="set-count"> ({(ps.scopes || []).length})</span>
          </span>
        </label>
      ))}
    </div>
  );
}

export function ApiKeysSettings() {
  const drawer = useEntityDrawerOptional();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [allScopes, setAllScopes] = useState<string[]>([]);
  const [permissionSets, setPermissionSets] = useState<PermissionSet[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState("");
  const [ttl, setTtl] = useState<PatTtlPreset>("7d");
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(DEFAULT_PAT_SCOPES),
  );
  const [selectedSets, setSelectedSets] = useState<Set<string>>(new Set());
  const [plaintext, setPlaintext] = useState<string | null>(null);

  const [editToken, setEditToken] = useState<ApiToken | null>(null);
  const [editScopes, setEditScopes] = useState<Set<string>>(new Set());
  const [editSets, setEditSets] = useState<Set<string>>(new Set());
  const [editError, setEditError] = useState<string | null>(null);

  const groups = useMemo(() => groupPatScopes(allScopes), [allScopes]);
  const editGroups = useMemo(() => {
    if (!editToken) return groups;
    return groupPatScopesForEdit(
      allScopes,
      editToken.extra_scopes || editToken.scopes || [],
    ).groups;
  }, [allScopes, editToken, groups]);

  const setById = useMemo(() => {
    const m = new Map<string, PermissionSet>();
    for (const ps of permissionSets) m.set(ps.id, ps);
    return m;
  }, [permissionSets]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{
        tokens: ApiToken[];
        scopes: string[];
        permissionSets: PermissionSet[];
      }>("/cockpit/api/tokens");
      setTokens(res.tokens || []);
      setPermissionSets(res.permissionSets || []);
      const scopes = res.scopes || [];
      setAllScopes(scopes);
      setSelected((prev) => {
        if (prev.size > 0) return prev;
        return new Set(DEFAULT_PAT_SCOPES.filter((s) => scopes.includes(s)));
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const active = tokens.filter((t) => !t.revoked_at);
  const revoked = tokens.filter((t) => !!t.revoked_at);

  function toggleScope(scope: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(scope)) next.delete(scope);
      else next.add(scope);
      return next;
    });
  }

  function toggleEditScope(scope: string) {
    setEditScopes((prev) => {
      const next = new Set(prev);
      if (next.has(scope)) next.delete(scope);
      else next.add(scope);
      return next;
    });
  }

  function toggleAll() {
    const allOn = allScopes.every((s) => selected.has(s));
    setSelected(allOn ? new Set() : new Set(allScopes));
  }

  function toggleSet(id: string) {
    setSelectedSets((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleEditSet(id: string) {
    setEditSets((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function onIssue() {
    if (!name.trim()) {
      setError("Name required");
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    setPlaintext(null);
    try {
      const res = await apiSend<{ token: IssuedApiToken }>(
        "/cockpit/api/tokens",
        "POST",
        {
          name: name.trim(),
          scopes: Array.from(selected),
          setIds: Array.from(selectedSets),
          ttlPreset: ttl,
        },
      );
      const plain = res.token?.token_plaintext || "";
      if (!plain) throw new Error("no token returned");
      setPlaintext(plain);
      setOk("Token created — copy now; shown once.");
      setName("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onRevoke(id: string) {
    if (!window.confirm("Revoke this token? It stops working immediately.")) {
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await apiSend(`/cockpit/api/tokens/${id}/revoke`, "POST");
      setOk("Token revoked");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function openToken(id: string) {
    drawer?.openEntity("api_keys", id);
  }

  function openEdit(t: ApiToken) {
    setEditToken(t);
    setEditScopes(new Set(t.extra_scopes || []));
    setEditSets(new Set(t.permission_set_ids || []));
    setEditError(null);
  }

  async function onSaveScopes() {
    if (!editToken) return;
    setBusy(true);
    setError(null);
    setEditError(null);
    setOk(null);
    try {
      const res = await apiSend<{
        scopes?: string[];
        dropped?: string[];
      }>(`/cockpit/api/tokens/${editToken.id}/scopes`, "POST", {
        scopes: Array.from(editScopes),
      });
      await apiSend(`/cockpit/api/tokens/${editToken.id}/sets`, "POST", {
        setIds: Array.from(editSets),
      });
      const dropped = res.dropped || [];
      setOk(
        dropped.length
          ? `Grants updated (dropped retired: ${dropped.join(", ")})`
          : "Grants updated",
      );
      setEditToken(null);
      await load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setEditError(msg);
      setError(msg);
    } finally {
      setBusy(false);
    }
  }

  async function copyPlain() {
    if (!plaintext) return;
    try {
      await navigator.clipboard.writeText(plaintext);
      setOk("Copied to clipboard");
    } catch {
      setError("Copy failed — select the token manually");
    }
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>API keys</h1>
          <p>
            Personal access tokens (<code>cbpat_…</code>) for MCP, CLI, and
            agents. Plaintext shown once on create.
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

      <section className="settings-card">
        <h2>Issue new token</h2>
        <div className="settings-grid">
          <div className="form-field">
            <label htmlFor="pat-name">Name</label>
            <input
              id="pat-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Cursor CLI, Claude MCP"
              autoComplete="off"
            />
          </div>
          <div className="form-field">
            <label htmlFor="pat-ttl">TTL</label>
            <select
              id="pat-ttl"
              value={ttl}
              onChange={(e) => setTtl(e.target.value as PatTtlPreset)}
            >
              {TTL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field settings-span-2">
            <label>Permission sets</label>
            <p className="settings-hint">
              Multiple ok — unioned into effective scopes.{" "}
              <Link href="/settings/permission-sets">Manage sets</Link>
            </p>
            <SetPicker
              sets={permissionSets}
              selected={selectedSets}
              onToggle={toggleSet}
            />
          </div>
          <div className="form-field settings-span-2">
            <div className="scope-head">
              <label>Extra freeform scopes</label>
              <button
                type="button"
                className="btn-link"
                onClick={toggleAll}
                disabled={!allScopes.length}
              >
                {allScopes.length && allScopes.every((s) => selected.has(s))
                  ? "Deselect all"
                  : "Select all"}
              </button>
            </div>
            {groups.length === 0 ? (
              <p className="settings-hint">Loading scopes…</p>
            ) : (
              <ScopeGrid
                groups={groups}
                selected={selected}
                onToggle={toggleScope}
                idPrefix="sc"
              />
            )}
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void onIssue()}
        >
          Create token
        </button>
        {plaintext ? (
          <div className="pat-once">
            <div className="pat-once-head">
              <strong>Copy now — shown once</strong>
              <button type="button" className="btn" onClick={() => void copyPlain()}>
                Copy
              </button>
            </div>
            <pre>{plaintext}</pre>
          </div>
        ) : null}
      </section>

      <section className="settings-card">
        <h2>Active tokens</h2>
        <DataTable columns={ACTIVE_COLUMNS} empty="No active tokens.">
          {active.length === 0
            ? undefined
            : active.map((t) => (
                <tr
                  key={t.id}
                  className="row-clickable"
                  onClick={() => openToken(t.id)}
                >
                  <td>
                    <NameButton onOpen={() => openToken(t.id)}>
                      {t.name || "—"}
                    </NameButton>
                  </td>
                  <td>
                    <code>{t.token_prefix || "—"}</code>
                  </td>
                  <td className="td-scopes">
                    {(t.permission_set_ids || [])
                      .map((id) => setById.get(id)?.slug || id.slice(0, 8))
                      .join(", ") || "—"}
                  </td>
                  <td className="td-scopes">
                    {(t.scopes || []).join(", ") || "—"}
                  </td>
                  <td>
                    {t.expires_at
                      ? new Date(t.expires_at).toLocaleDateString()
                      : "never"}
                  </td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel="Open"
                      onPrimary={() => openToken(t.id)}
                      more={[
                        { label: "Edit grants", onClick: () => openEdit(t) },
                        {
                          label: "Revoke",
                          danger: true,
                          onClick: () => {
                            if (busy) return;
                            void onRevoke(t.id);
                          },
                        },
                      ]}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      </section>

      {revoked.length > 0 ? (
        <section className="settings-card settings-card-muted">
          <h2>Revoked tokens</h2>
          <DataTable columns={REVOKED_COLUMNS} empty="No revoked tokens.">
            {revoked.map((t) => (
              <tr
                key={t.id}
                className="row-clickable"
                onClick={() => openToken(t.id)}
              >
                <td>
                  <NameButton onOpen={() => openToken(t.id)}>
                    {t.name || "—"}
                  </NameButton>
                </td>
                <td>
                  <code>{t.token_prefix || "—"}</code>
                </td>
                <td className="td-scopes">
                  {(t.scopes || []).join(", ") || "—"}
                </td>
                <td>
                  {t.revoked_at
                    ? new Date(t.revoked_at).toLocaleDateString()
                    : "—"}
                </td>
                <td className="td-actions">
                  <RowActions
                    primaryLabel="Open"
                    onPrimary={() => openToken(t.id)}
                  />
                </td>
              </tr>
            ))}
          </DataTable>
        </section>
      ) : null}

      <Modal
        open={!!editToken}
        title={
          editToken
            ? `Edit grants · ${editToken.token_prefix || "token"}`
            : "Edit grants"
        }
        onClose={() => {
          setEditToken(null);
          setEditError(null);
        }}
        footer={
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setEditToken(null);
                setEditError(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void onSaveScopes()}
            >
              Save grants
            </button>
          </>
        }
      >
        <p className="settings-hint">
          Plaintext unchanged. Effective scopes = sets ∪ extras (active only).
        </p>
        {editError ? <div className="error">{editError}</div> : null}
        <div className="form-field" style={{ marginBottom: "0.85rem" }}>
          <label>Permission sets</label>
          <SetPicker
            sets={permissionSets}
            selected={editSets}
            onToggle={toggleEditSet}
          />
        </div>
        <div className="form-field">
          <label>Extra freeform scopes</label>
          <ScopeGrid
            groups={editGroups}
            selected={editScopes}
            onToggle={toggleEditScope}
            idPrefix="ed"
          />
        </div>
      </Modal>
    </>
  );
}
