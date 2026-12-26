"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { Modal } from "@/components/Modal";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  SKILL_DOMAINS,
  SKILL_STATUSES,
  githubBlobUrl,
  slugify,
  type Skill,
  type SkillDomain,
  type SkillFamily,
  type SkillStatus,
} from "@/lib/skills";

const SKILL_COLUMNS = [
  { key: "name", label: "Name" },
  { key: "family", label: "Family" },
  { key: "status", label: "Status" },
  { key: "domain", label: "Domain" },
  { key: "slug", label: "Slug" },
  { key: "actions", label: "" },
];

type SkillsPayload = { ok: true; skills: Skill[] };
type FamiliesPayload = { ok: true; families: SkillFamily[] };
type SkillDetailPayload = { ok: true; skill: Skill };

export function KnowledgeSettings() {
  const drawer = useEntityDrawerOptional();
  const [families, setFamilies] = useState<SkillFamily[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [familyFilter, setFamilyFilter] = useState<string>("");
  const [domainFilter, setDomainFilter] = useState<string>("");
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Skill | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newSlug, setNewSlug] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newSummary, setNewSummary] = useState("");
  const [newDomain, setNewDomain] = useState<SkillDomain>("platform");
  const [newFamily, setNewFamily] = useState("");

  const [familiesOpen, setFamiliesOpen] = useState(false);
  const [famSlug, setFamSlug] = useState("");
  const [famTitle, setFamTitle] = useState("");
  const [famDomain, setFamDomain] = useState<SkillDomain>("platform");
  const [famSort, setFamSort] = useState(100);

  const loadFamilies = useCallback(async () => {
    const res = await apiGet<FamiliesPayload>("/cockpit/api/skill-families");
    setFamilies(res.families || []);
  }, []);

  const loadSkills = useCallback(async () => {
    const params = new URLSearchParams();
    if (familyFilter) params.set("family", familyFilter);
    if (domainFilter) params.set("domain", domainFilter);
    if (q.trim()) params.set("q", q.trim());
    const qs = params.toString();
    const res = await apiGet<SkillsPayload>(
      `/cockpit/api/skills${qs ? `?${qs}` : ""}`,
    );
    setSkills(res.skills || []);
  }, [familyFilter, domainFilter, q]);

  const load = useCallback(async () => {
    setError(null);
    try {
      await Promise.all([loadFamilies(), loadSkills()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [loadFamilies, loadSkills]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    void (async () => {
      try {
        const res = await apiGet<SkillDetailPayload>(
          `/cockpit/api/skills/${selectedId}`,
        );
        if (!cancelled) setDetail(res.skill);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (!cancelled) setDetailLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const activeFamilies = families.filter((f) => f.status === "active");
  const familyTitle = (slug: string) =>
    families.find((f) => f.slug === slug)?.title || slug;

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("skills");
  const { filterRows: relFilterRows } = relFilter;

  // Narrow before grouping, so an empty family simply disappears from the tree.
  const visibleSkills = useMemo(
    () => relFilterRows(skills, (s) => s.id),
    [skills, relFilterRows],
  );

  const grouped = (() => {
    const map = new Map<string, Skill[]>();
    for (const s of visibleSkills) {
      const key = s.family || "ungrouped";
      const list = map.get(key) || [];
      list.push(s);
      map.set(key, list);
    }
    const order = families.map((f) => f.slug);
    const keys = Array.from(map.keys()).sort((a, b) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      if (ia === -1 && ib === -1) return a.localeCompare(b);
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
    return keys.map((k) => ({ family: k, skills: map.get(k)! }));
  })();

  function resetCreate() {
    setNewSlug("");
    setNewTitle("");
    setNewSummary("");
    setNewDomain("platform");
    setNewFamily(activeFamilies[0]?.slug || "");
  }

  async function onCreate() {
    const title = newTitle.trim();
    const slug = slugify(newSlug.trim() || title);
    if (!title || !slug || !newFamily) {
      setError("Title, slug, and family required");
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await apiSend<{
        ok: true;
        skill: Skill;
        dispatched?: boolean;
        dispatchError?: string;
      }>("/cockpit/api/skills", "POST", {
        slug,
        title,
        summary: newSummary.trim(),
        domain: newDomain,
        family: newFamily,
        kind: "skill",
        dispatch: true,
      });
      if (res.dispatched) {
        setOk(`Created “${res.skill.slug}” and dispatched Cockpit Builder.`);
      } else {
        setOk(
          `Created draft “${res.skill.slug}”${
            res.dispatchError ? ` — dispatch skipped: ${res.dispatchError}` : ""
          }`,
        );
      }
      setCreateOpen(false);
      resetCreate();
      setSelectedId(res.skill.id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function openSkill(id: string) {
    drawer?.openEntity("skills", id);
  }

  async function onDispatch(id?: string) {
    const skillId = id ?? selectedId;
    if (!skillId) return;
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await apiSend(`/cockpit/api/skills/${skillId}/dispatch`, "POST", {});
      setOk("Builder run started — PR labeled routine on green CI.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onPatchSkill(patch: {
    status?: SkillStatus;
    family?: string;
    title?: string;
    summary?: string;
  }) {
    if (!selectedId) return;
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await apiSend<{ ok: true; skill: Skill }>(
        `/cockpit/api/skills/${selectedId}`,
        "PATCH",
        patch,
      );
      setDetail((prev) => (prev ? { ...prev, ...res.skill } : res.skill));
      setOk("Skill updated");
      await loadSkills();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onCreateFamily() {
    const title = famTitle.trim();
    const slug = slugify(famSlug.trim() || title);
    if (!title || !slug) {
      setError("Family title and slug required");
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await apiSend("/cockpit/api/skill-families", "POST", {
        slug,
        title,
        domain: famDomain,
        sort: famSort,
      });
      setOk(`Family “${slug}” created`);
      setFamSlug("");
      setFamTitle("");
      setFamSort(100);
      await loadFamilies();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onPatchFamily(
    id: string,
    patch: { sort?: number; status?: string; title?: string },
  ) {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await apiSend(`/cockpit/api/skill-families?id=${id}`, "PATCH", patch);
      setOk("Family updated");
      await loadFamilies();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Knowledge</h1>
          <p>
            Skills registry — browse by family, create drafts, dispatch Cockpit
            Builder (routine PR).
          </p>
        </div>
        <div className="knowledge-head-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void load()}
          >
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => {
              resetCreate();
              setCreateOpen(true);
            }}
          >
            New skill
          </button>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}
      {ok ? <div className="flash-ok">{ok}</div> : null}

      <section className="settings-card knowledge-filters">
        <div className="knowledge-filter-row">
          <div className="form-field knowledge-search">
            <label htmlFor="kn-q">Search</label>
            <input
              id="kn-q"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="title, slug, summary…"
            />
          </div>
          <div className="form-field">
            <label htmlFor="kn-domain">Domain</label>
            <select
              id="kn-domain"
              value={domainFilter}
              onChange={(e) => setDomainFilter(e.target.value)}
            >
              <option value="">All domains</option>
              {SKILL_DOMAINS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="knowledge-chips" role="list">
          <button
            type="button"
            role="listitem"
            className={`chip knowledge-chip ${familyFilter === "" ? "chip-ok" : ""}`}
            onClick={() => setFamilyFilter("")}
          >
            All families
          </button>
          {activeFamilies.map((f) => (
            <button
              key={f.id}
              type="button"
              role="listitem"
              className={`chip knowledge-chip ${
                familyFilter === f.slug ? "chip-ok" : ""
              }`}
              onClick={() =>
                setFamilyFilter((cur) => (cur === f.slug ? "" : f.slug))
              }
              title={f.domain}
            >
              {f.title}
            </button>
          ))}
        </div>
      </section>

      <RelFilterBanner
        state={relFilter}
        shown={visibleSkills.length}
        noun="Skills"
      />

      <div className="knowledge-layout">
        <section className="settings-card knowledge-tree">
          <h2>Skills</h2>
          <DataTable columns={SKILL_COLUMNS} empty="No skills match.">
            {grouped.length === 0
              ? undefined
              : grouped.flatMap((g) =>
                  g.skills.map((s) => (
                    <tr
                      key={s.id}
                      className="row-clickable"
                      onClick={() => openSkill(s.id)}
                    >
                      <td>
                        <NameButton onOpen={() => openSkill(s.id)}>
                          {s.title}
                        </NameButton>
                      </td>
                      <td>{familyTitle(g.family)}</td>
                      <td>
                        <span className={`chip chip-${statusChip(s.status)}`}>
                          {s.status}
                        </span>
                      </td>
                      <td>
                        <span className="chip">{s.domain}</span>
                      </td>
                      <td className="mono">{s.slug}</td>
                      <td className="td-actions">
                        <RowActions
                          primaryLabel="Open"
                          onPrimary={() => openSkill(s.id)}
                          more={[
                            {
                              label: "Edit",
                              onClick: () => setSelectedId(s.id),
                            },
                            {
                              label: "Dispatch builder",
                              onClick: () => {
                                if (busy) return;
                                setSelectedId(s.id);
                                void onDispatch(s.id);
                              },
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  )),
                )}
          </DataTable>
        </section>

        <section className="settings-card knowledge-detail">
          <h2>Detail</h2>
          {!selectedId ? (
            <div className="empty">Select a skill.</div>
          ) : detailLoading || !detail ? (
            <div className="empty">Loading…</div>
          ) : (
            <div className="knowledge-detail-body">
              <div className="knowledge-detail-head">
                <h3>{detail.title}</h3>
                <p className="muted mono">{detail.slug}</p>
              </div>
              <p className="knowledge-summary">
                {detail.summary || <span className="muted">No summary</span>}
              </p>
              <dl className="knowledge-props">
                <div>
                  <dt>Status</dt>
                  <dd>
                    <select
                      value={detail.status}
                      disabled={busy}
                      onChange={(e) =>
                        void onPatchSkill({
                          status: e.target.value as SkillStatus,
                        })
                      }
                    >
                      {SKILL_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </dd>
                </div>
                <div>
                  <dt>Family</dt>
                  <dd>
                    <select
                      value={detail.family}
                      disabled={busy}
                      onChange={(e) =>
                        void onPatchSkill({ family: e.target.value })
                      }
                    >
                      {families.map((f) => (
                        <option key={f.id} value={f.slug}>
                          {f.title}
                        </option>
                      ))}
                    </select>
                  </dd>
                </div>
                <div>
                  <dt>Domain</dt>
                  <dd className="mono">{detail.domain}</dd>
                </div>
                <div>
                  <dt>Kind</dt>
                  <dd className="mono">{detail.kind}</dd>
                </div>
                <div className="knowledge-props-span">
                  <dt>Path</dt>
                  <dd>
                    {detail.wiki_source_path ? (
                      <a
                        href={githubBlobUrl(detail.wiki_source_path)}
                        target="_blank"
                        rel="noreferrer"
                        className="mono"
                      >
                        {detail.wiki_source_path}
                      </a>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </dd>
                </div>
              </dl>
              <div className="knowledge-detail-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void onDispatch()}
                >
                  Dispatch builder
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    resetCreate();
                    setCreateOpen(true);
                  }}
                >
                  New skill
                </button>
              </div>
              <div className="knowledge-body-preview">
                <h4>Body preview</h4>
                <pre>{detail.body_md || "(empty — draft not written yet)"}</pre>
              </div>
            </div>
          )}
        </section>
      </div>

      <section className="settings-card knowledge-families-admin">
        <button
          type="button"
          className="knowledge-collapse-toggle"
          onClick={() => setFamiliesOpen((v) => !v)}
          aria-expanded={familiesOpen}
        >
          <h2>Family admin</h2>
          <span className="muted">{familiesOpen ? "Hide" : "Show"}</span>
        </button>
        {familiesOpen ? (
          <>
            <p className="settings-hint">
              Families are DB source of truth — create/edit here; sync validates
              skill metadata.family against these slugs.
            </p>
            <div className="settings-grid">
              <div className="form-field">
                <label htmlFor="fam-slug">Slug</label>
                <input
                  id="fam-slug"
                  value={famSlug}
                  onChange={(e) => setFamSlug(e.target.value)}
                  placeholder="e.g. meeting"
                />
              </div>
              <div className="form-field">
                <label htmlFor="fam-title">Title</label>
                <input
                  id="fam-title"
                  value={famTitle}
                  onChange={(e) => setFamTitle(e.target.value)}
                  placeholder="Meetings"
                />
              </div>
              <div className="form-field">
                <label htmlFor="fam-domain">Domain</label>
                <select
                  id="fam-domain"
                  value={famDomain}
                  onChange={(e) =>
                    setFamDomain(e.target.value as SkillDomain)
                  }
                >
                  {SKILL_DOMAINS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="fam-sort">Sort</label>
                <input
                  id="fam-sort"
                  type="number"
                  value={famSort}
                  onChange={(e) => setFamSort(Number(e.target.value) || 100)}
                />
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void onCreateFamily()}
            >
              Add family
            </button>
            <div className="table-wrap" style={{ marginTop: "1rem" }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Sort</th>
                    <th>Slug</th>
                    <th>Title</th>
                    <th>Domain</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {families.map((f) => (
                    <tr key={f.id}>
                      <td>
                        <input
                          className="knowledge-sort-input"
                          type="number"
                          defaultValue={f.sort}
                          disabled={busy}
                          onBlur={(e) => {
                            const next = Number(e.target.value);
                            if (
                              Number.isFinite(next) &&
                              Math.trunc(next) !== f.sort
                            ) {
                              void onPatchFamily(f.id, {
                                sort: Math.trunc(next),
                              });
                            }
                          }}
                        />
                      </td>
                      <td className="mono">{f.slug}</td>
                      <td>{f.title}</td>
                      <td className="mono">{f.domain}</td>
                      <td>
                        <span
                          className={`chip ${
                            f.status === "active" ? "chip-ok" : "chip-off"
                          }`}
                        >
                          {f.status}
                        </span>
                      </td>
                      <td className="td-actions">
                        {f.status === "active" ? (
                          <button
                            type="button"
                            className="btn"
                            disabled={busy}
                            onClick={() =>
                              void onPatchFamily(f.id, {
                                status: "deprecated",
                              })
                            }
                          >
                            Deprecate
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn"
                            disabled={busy}
                            onClick={() =>
                              void onPatchFamily(f.id, { status: "active" })
                            }
                          >
                            Activate
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </section>

      <Modal
        open={createOpen}
        title="New skill"
        onClose={() => !busy && setCreateOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void onCreate()}
            >
              {busy ? "Creating…" : "Create & dispatch"}
            </button>
          </>
        }
      >
        <div className="form-field">
          <label htmlFor="sk-title">Title</label>
          <input
            id="sk-title"
            value={newTitle}
            onChange={(e) => {
              setNewTitle(e.target.value);
              if (!newSlug || newSlug === slugify(newTitle)) {
                setNewSlug(slugify(e.target.value));
              }
            }}
            placeholder="e.g. Extract Meeting"
          />
        </div>
        <div className="form-field">
          <label htmlFor="sk-slug">Slug</label>
          <input
            id="sk-slug"
            value={newSlug}
            onChange={(e) => setNewSlug(e.target.value)}
            placeholder="extract-meeting"
          />
        </div>
        <div className="form-field">
          <label htmlFor="sk-summary">Summary</label>
          <textarea
            id="sk-summary"
            rows={3}
            value={newSummary}
            onChange={(e) => setNewSummary(e.target.value)}
            placeholder="One-line description for the skill"
          />
        </div>
        <div className="form-field">
          <label htmlFor="sk-domain">Domain</label>
          <select
            id="sk-domain"
            value={newDomain}
            onChange={(e) => setNewDomain(e.target.value as SkillDomain)}
          >
            {SKILL_DOMAINS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="sk-family">Family</label>
          <select
            id="sk-family"
            value={newFamily}
            onChange={(e) => setNewFamily(e.target.value)}
          >
            <option value="">Select…</option>
            {activeFamilies.map((f) => (
              <option key={f.id} value={f.slug}>
                {f.title} ({f.domain})
              </option>
            ))}
          </select>
        </div>
        <p className="settings-hint">
          Creates a draft row, reserves{" "}
          <code className="mono">
            (internal agent config){slugify(newSlug || newTitle) || "<slug>"}/SKILL.md
          </code>
          , then starts Cockpit Builder with label <code>routine</code>.
        </p>
      </Modal>
    </>
  );
}

function statusChip(status: string): string {
  if (status === "active") return "ok";
  if (status === "draft") return "warn";
  return "off";
}
