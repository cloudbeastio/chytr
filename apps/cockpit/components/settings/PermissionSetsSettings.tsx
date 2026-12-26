"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, ApiRequestError, apiSend } from "@/lib/api/client";
import type { PatScopeRow, PermissionSet } from "@/lib/permissionSets";
import { groupPatScopes } from "@/lib/patScopes";

const ACTIVE_COLUMNS = [
  { key: "name", label: "Name" },
  { key: "slug", label: "Slug" },
  { key: "scopes", label: "Scopes" },
  { key: "actions", label: "" },
];

const PROFILE_COLUMNS = [
  { key: "name", label: "Name" },
  { key: "slug", label: "Slug" },
  { key: "sets", label: "Sets" },
  { key: "users", label: "Users" },
  { key: "actions", label: "" },
];

const ARCHIVED_COLUMNS = [
  { key: "name", label: "Name" },
  { key: "slug", label: "Slug" },
  { key: "actions", label: "" },
];

/** Classifies a mutation failure: a 403 is the admin-gate refusal (SQLSTATE
 *  42501, needs the distinct banner); anything else — including the
 *  immutable-admin-sentinel refusal (SQLSTATE 22023, fires even for admins —
 *  a business-rule refusal, not access-control) — is shown as the RPC's own
 *  message, verbatim, with no relabeling. */
function describeMutationError(e: unknown): { adminRequired: boolean; message: string } {
  const message = e instanceof Error ? e.message : String(e);
  const adminRequired = e instanceof ApiRequestError && e.status === 403;
  return { adminRequired, message };
}

function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

export function PermissionSetsSettings() {
  const drawer = useEntityDrawerOptional();
  const [sets, setSets] = useState<PermissionSet[]>([]);
  const [scopeRows, setScopeRows] = useState<PatScopeRow[]>([]);
  const [usersEnabled, setUsersEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set only for a 42501 admin-gate refusal (the 2026-09-23 hardening
  // migration gates permission_set_upsert/_archive on app_admin_bypass()).
  // The immutable-admin-sentinel refusal raises SQLSTATE 22023 — a different,
  // non-403 error by SQLSTATE, not just by convention — and is shown as a
  // plain verbatim message instead — see onSave/onArchive.
  const [adminRequired, setAdminRequired] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [editId, setEditId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // Profiles (T#######): a named bundle of SETS. No direct scopes.
  const [tab, setTab] = useState<"sets" | "profiles">("sets");
  const [pEditId, setPEditId] = useState<string | null>(null);
  const [pName, setPName] = useState("");
  const [pSlug, setPSlug] = useState("");
  const [pSlugTouched, setPSlugTouched] = useState(false);
  const [pDescription, setPDescription] = useState("");
  const [pIncluded, setPIncluded] = useState<Set<string>>(new Set());

  const activeScopes = useMemo(
    () => scopeRows.filter((s) => s.status === "active").map((s) => s.scope),
    [scopeRows],
  );
  const groups = useMemo(() => groupPatScopes(activeScopes), [activeScopes]);
  const retired = useMemo(
    () => scopeRows.filter((s) => s.status === "retired"),
    [scopeRows],
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{
        sets: PermissionSet[];
        scopes: PatScopeRow[];
        usersEnabled: boolean;
      }>("/cockpit/api/permission-sets?archived=1");
      setSets(res.sets || []);
      setScopeRows(res.scopes || []);
      setUsersEnabled(Boolean(res.usersEnabled));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function resetForm() {
    setEditId(null);
    setName("");
    setSlug("");
    setSlugTouched(false);
    setDescription("");
    setSelected(new Set());
  }

  function openSet(id: string) {
    drawer?.openEntity("permission_sets", id);
  }

  function startEdit(ps: PermissionSet) {
    setEditId(ps.id);
    setName(ps.name);
    setSlug(ps.slug);
    setSlugTouched(true);
    setDescription(ps.description || "");
    setSelected(new Set(ps.scopes || []));
    setOk(null);
    setError(null);
  }

  function toggle(scope: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(scope)) next.delete(scope);
      else next.add(scope);
      return next;
    });
  }

  async function onSave() {
    if (!name.trim()) {
      setError("Name required");
      return;
    }
    const s = (slugTouched ? slug : slugify(name)).trim();
    if (!s) {
      setError("Slug required");
      return;
    }
    setBusy(true);
    setError(null);
    setAdminRequired(false);
    setOk(null);
    try {
      await apiSend("/cockpit/api/permission-sets", "POST", {
        id: editId || undefined,
        slug: s,
        name: name.trim(),
        description: description.trim() || undefined,
        scopes: Array.from(selected),
      });
      setOk(editId ? "Set updated" : "Set created");
      resetForm();
      await load();
    } catch (e) {
      const { adminRequired: gated, message } = describeMutationError(e);
      setAdminRequired(gated);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function onArchive(id: string) {
    if (!window.confirm("Archive this set? Removed from all PATs.")) return;
    setBusy(true);
    setError(null);
    setAdminRequired(false);
    setOk(null);
    try {
      await apiSend("/cockpit/api/permission-sets", "PATCH", {
        op: "archive",
        id,
      });
      setOk("Set archived");
      if (editId === id) resetForm();
      await load();
    } catch (e) {
      const { adminRequired: gated, message } = describeMutationError(e);
      setAdminRequired(gated);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  function resetProfileForm() {
    setPEditId(null);
    setPName("");
    setPSlug("");
    setPSlugTouched(false);
    setPDescription("");
    setPIncluded(new Set());
  }

  function startEditProfile(ps: PermissionSet) {
    setPEditId(ps.id);
    setPName(ps.name);
    setPSlug(ps.slug);
    setPSlugTouched(true);
    setPDescription(ps.description || "");
    setPIncluded(new Set(ps.include_set_ids || []));
    setOk(null);
    setError(null);
  }

  function toggleIncluded(id: string) {
    setPIncluded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function mutateProfile(
    run: () => Promise<unknown>,
    success: string,
    afterOk?: () => void,
  ) {
    setBusy(true);
    setError(null);
    setAdminRequired(false);
    setOk(null);
    try {
      await run();
      setOk(success);
      afterOk?.();
      await load();
    } catch (e) {
      const { adminRequired: gated, message } = describeMutationError(e);
      setAdminRequired(gated);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function onSaveProfile() {
    if (!pName.trim()) {
      setError("Name required");
      return;
    }
    const sl = (pSlugTouched ? pSlug : slugify(pName)).trim();
    if (!sl) {
      setError("Slug required");
      return;
    }
    await mutateProfile(
      () =>
        apiSend("/cockpit/api/permission-sets", "POST", {
          kind: "profile",
          id: pEditId || undefined,
          slug: sl,
          name: pName.trim(),
          description: pDescription.trim() || undefined,
          includeSetIds: Array.from(pIncluded),
        }),
      pEditId ? "Profile updated" : "Profile created",
      resetProfileForm,
    );
  }

  async function onCloneProfile(ps: PermissionSet) {
    const nm = window.prompt("Name for the copy", `${ps.name} (copy)`);
    if (!nm || !nm.trim()) return;
    await mutateProfile(
      () =>
        apiSend("/cockpit/api/permission-sets", "PATCH", {
          op: "clone",
          id: ps.id,
          name: nm.trim(),
          slug: slugify(nm),
        }),
      "Profile cloned",
    );
  }

  async function onArchiveProfile(ps: PermissionSet) {
    const n = ps.assigned_user_count ?? 0;
    const warn =
      n > 0
        ? `Archive "${ps.name}"? ${n} user(s) hold it and will lose the access it grants until you assign another profile.`
        : `Archive "${ps.name}"?`;
    if (!window.confirm(warn)) return;
    await mutateProfile(
      () => apiSend("/cockpit/api/permission-sets", "PATCH", { op: "archive", id: ps.id }),
      "Profile archived",
      () => {
        if (pEditId === ps.id) resetProfileForm();
      },
    );
  }

  const plainSets = sets.filter((s) => s.kind !== "profile");
  const activeSets = plainSets.filter((s) => s.status === "active");
  const archivedSets = plainSets.filter((s) => s.status === "archived");
  const profiles = sets.filter((s) => s.kind === "profile");
  const activeProfiles = profiles.filter((s) => s.status === "active");
  const archivedProfiles = profiles.filter((s) => s.status === "archived");
  // Bundle candidates: active ordinary sets, never the admin sentinel (the DB refuses it too).
  const bundleCandidates = activeSets.filter((s) => s.slug !== "admin");
  const previewScopes = useMemo(() => {
    const u = new Set<string>();
    for (const cs of bundleCandidates) {
      if (pIncluded.has(cs.id)) (cs.scopes || []).forEach((sc) => u.add(sc));
    }
    return Array.from(u).sort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sets, pIncluded]);

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Permission sets</h1>
          <p>
            Sets are named scope bundles; profiles bundle sets for signed-in users. Docs:{" "}
            <code>docs/security/permission-sets.md</code>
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

      <div className="settings-row" role="tablist" aria-label="Permission sets and profiles">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "sets"}
          className={tab === "sets" ? "btn btn-primary" : "btn"}
          onClick={() => setTab("sets")}
        >
          Sets
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "profiles"}
          className={tab === "profiles" ? "btn btn-primary" : "btn"}
          onClick={() => setTab("profiles")}
        >
          Profiles
        </button>
      </div>

      {error ? (
        <div className="error">
          {adminRequired ? (
            <>
              <strong>Admin access required (app session).</strong> {error}
            </>
          ) : (
            error
          )}
        </div>
      ) : null}
      {ok ? <div className="flash-ok">{ok}</div> : null}

      {tab === "profiles" ? (
        <>
          <section className="settings-card">
            <h2>{pEditId ? "Edit profile" : "New profile"}</h2>
            <p className="settings-hint">
              A profile is a named bundle of sets that an admin assigns to a user at invite time.
              It carries no scopes of its own, is live (editing an included set updates everyone
              who holds the profile), and can never include the <code>admin</code> set or a set
              with a <code>marketing:*:write</code> scope.
            </p>
            <div className="settings-grid">
              <div className="form-field">
                <label htmlFor="pp-name">Name</label>
                <input
                  id="pp-name"
                  value={pName}
                  onChange={(e) => {
                    setPName(e.target.value);
                    if (!pSlugTouched) setPSlug(slugify(e.target.value));
                  }}
                  placeholder="e.g. Consultant"
                />
              </div>
              <div className="form-field">
                <label htmlFor="pp-slug">Slug</label>
                <input
                  id="pp-slug"
                  value={pSlug}
                  onChange={(e) => {
                    setPSlugTouched(true);
                    setPSlug(e.target.value);
                  }}
                  placeholder="consultant"
                />
              </div>
              <div className="form-field settings-span-2">
                <label htmlFor="pp-desc">Description</label>
                <input
                  id="pp-desc"
                  value={pDescription}
                  onChange={(e) => setPDescription(e.target.value)}
                  placeholder="Optional"
                />
              </div>
              <div className="form-field settings-span-2">
                <label>Sets in this profile</label>
                <div className="scope-grid">
                  {bundleCandidates.map((cs) => {
                    const id = `pp_inc_${cs.id}`;
                    return (
                      <label key={cs.id} className="scope-check" htmlFor={id}>
                        <input
                          id={id}
                          type="checkbox"
                          checked={pIncluded.has(cs.id)}
                          onChange={() => toggleIncluded(cs.id)}
                        />
                        <span>
                          {cs.name} <code>{cs.slug}</code> ({(cs.scopes || []).length})
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
              <div className="form-field settings-span-2">
                <label>Resulting scopes ({previewScopes.length})</label>
                <p className="settings-hint">
                  {previewScopes.length ? previewScopes.join(", ") : "Pick at least one set."}
                </p>
              </div>
            </div>
            <div className="settings-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void onSaveProfile()}
              >
                {pEditId ? "Save profile" : "Create profile"}
              </button>
              {pEditId ? (
                <button type="button" className="btn" disabled={busy} onClick={resetProfileForm}>
                  Cancel edit
                </button>
              ) : null}
            </div>
          </section>

          <section className="settings-card">
            <h2>Active profiles</h2>
            <DataTable columns={PROFILE_COLUMNS} empty="No profiles yet.">
              {activeProfiles.length === 0
                ? undefined
                : activeProfiles.map((ps) => (
                    <tr key={ps.id}>
                      <td>
                        <NameButton onOpen={() => openSet(ps.id)}>{ps.name}</NameButton>
                      </td>
                      <td>
                        <code>{ps.slug}</code>
                      </td>
                      <td>
                        {(ps.include_set_ids || [])
                          .map((id) => sets.find((x) => x.id === id)?.slug || id)
                          .join(", ") || "—"}
                      </td>
                      <td>{ps.assigned_user_count ?? 0}</td>
                      <td className="td-actions">
                        <RowActions
                          primaryLabel="Edit"
                          onPrimary={() => startEditProfile(ps)}
                          more={[
                            { label: "Clone", onClick: () => void onCloneProfile(ps) },
                            {
                              label: "Archive",
                              danger: true,
                              onClick: () => {
                                if (busy) return;
                                void onArchiveProfile(ps);
                              },
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  ))}
            </DataTable>
          </section>

          {archivedProfiles.length > 0 ? (
            <section className="settings-card settings-card-muted">
              <h2>Archived profiles</h2>
              <p className="settings-hint">
                {archivedProfiles.map((p) => p.name).join(", ")}
              </p>
            </section>
          ) : null}
        </>
      ) : null}

      {tab === "sets" ? (
      <>
      <section className="settings-card">
        <h2>{editId ? "Edit set" : "New set"}</h2>
        <div className="settings-grid">
          <div className="form-field">
            <label htmlFor="ps-name">Name</label>
            <input
              id="ps-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (!slugTouched) setSlug(slugify(e.target.value));
              }}
              placeholder="e.g. MCP readonly"
            />
          </div>
          <div className="form-field">
            <label htmlFor="ps-slug">Slug</label>
            <input
              id="ps-slug"
              value={slug}
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(e.target.value);
              }}
              placeholder="mcp-readonly"
            />
          </div>
          <div className="form-field settings-span-2">
            <label htmlFor="ps-desc">Description</label>
            <input
              id="ps-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional"
            />
          </div>
          <div className="form-field settings-span-2">
            <label>Scopes in set</label>
            <div className="scope-grid">
              {groups.map((g) => (
                <div key={g.label} className="scope-group">
                  <div className="scope-group-label">{g.label}</div>
                  {g.scopes.map((s) => {
                    const id = `ps_${s.replace(/:/g, "_")}`;
                    return (
                      <label key={s} className="scope-check" htmlFor={id}>
                        <input
                          id={id}
                          type="checkbox"
                          checked={selected.has(s)}
                          onChange={() => toggle(s)}
                        />
                        <span>{s}</span>
                      </label>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="settings-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void onSave()}
          >
            {editId ? "Save set" : "Create set"}
          </button>
          {editId ? (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={resetForm}
            >
              Cancel edit
            </button>
          ) : null}
        </div>
      </section>

      <section className="settings-card">
        <h2>Active sets</h2>
        <DataTable columns={ACTIVE_COLUMNS} empty="No sets yet.">
          {activeSets.length === 0
            ? undefined
            : activeSets.map((ps) => (
                <tr
                  key={ps.id}
                  className="row-clickable"
                  onClick={() => openSet(ps.id)}
                >
                  <td>
                    <NameButton onOpen={() => openSet(ps.id)}>
                      {ps.name}
                    </NameButton>
                  </td>
                  <td>
                    <code>{ps.slug}</code>
                  </td>
                  <td className="td-scopes">
                    {(ps.scopes || []).length} —{" "}
                    {(ps.scopes || []).slice(0, 6).join(", ")}
                    {(ps.scopes || []).length > 6 ? "…" : ""}
                  </td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel="Open"
                      onPrimary={() => openSet(ps.id)}
                      more={[
                        { label: "Edit", onClick: () => startEdit(ps) },
                        {
                          label: "Archive",
                          danger: true,
                          onClick: () => {
                            if (busy) return;
                            void onArchive(ps.id);
                          },
                        },
                      ]}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      </section>

      {archivedSets.length > 0 ? (
        <section className="settings-card settings-card-muted">
          <h2>Archived</h2>
          <DataTable columns={ARCHIVED_COLUMNS} empty="No archived sets.">
            {archivedSets.map((ps) => (
              <tr
                key={ps.id}
                className="row-clickable"
                onClick={() => openSet(ps.id)}
              >
                <td>
                  <NameButton onOpen={() => openSet(ps.id)}>
                    {ps.name}
                  </NameButton>
                </td>
                <td>
                  <code>{ps.slug}</code>
                </td>
                <td className="td-actions">
                  <RowActions
                    primaryLabel="Open"
                    onPrimary={() => openSet(ps.id)}
                  />
                </td>
              </tr>
            ))}
          </DataTable>
        </section>
      ) : null}

      </>
      ) : null}

      <section className="settings-card settings-card-muted">
        <h2>Users (feature flag)</h2>
        <p className="settings-hint">
          Flag <code>feature.permission_sets_users</code> ={" "}
          <strong>{usersEnabled ? "on" : "off"}</strong>. When off, granted
          sets resolve to the read-only floor only (RLS/MCP ignore user
          grants). See the <strong>Users &amp; grants</strong> panel below to
          manage per-user grants and effective scopes.
        </p>
      </section>

      {retired.length > 0 ? (
        <section className="settings-card settings-card-muted">
          <h2>Retired scopes (catalog)</h2>
          <p className="settings-hint">
            In <code>pat_scopes</code> with status=retired. Not issuable; stripped
            from effective PAT grants.
          </p>
          <p className="settings-hint">
            {retired.map((r) => r.scope).join(", ")}
          </p>
        </section>
      ) : null}
    </>
  );
}
