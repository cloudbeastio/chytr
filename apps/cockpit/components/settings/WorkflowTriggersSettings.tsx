"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { EntityRef } from "@/components/EntityRef";
import { Modal } from "@/components/Modal";
import { DataTable } from "@/components/ui/DataTable";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  TRIGGER_OPS,
  describeToggle,
  lastChangeLabel,
  toggleActor,
  totalEvents,
} from "@/lib/workflowTrigger";
import type {
  RegistryObject,
  RegistryTrigger,
  TriggerEventRow,
  TriggerTestResult,
  TriggerToggle,
} from "@/lib/workflowTrigger";
import {
  ACTION_KINDS,
  APPROVAL_ITEM_TYPES,
  PRIORITIES,
  builderToTrigger,
  chipToken,
  defaultDedupeKey,
  describeAction,
  emptyBuilderForm,
  parseOldJson,
  slugify,
  triggerToBuilder,
  validateBuilder,
  type BuilderForm,
  type ConditionKind,
  type ConditionRow,
} from "@/lib/workflowTriggerBuilder";

const COLUMNS = [
  { key: "name", label: "Name" },
  { key: "slug", label: "Slug" },
  { key: "desk", label: "Desk" },
  { key: "object", label: "Object" },
  { key: "ops", label: "Ops" },
  { key: "action", label: "Action" },
  { key: "enabled", label: "Enabled" },
  { key: "mode", label: "Mode" },
  { key: "events", label: "Events 24h" },
  { key: "last", label: "Last event" },
  { key: "change", label: "Last change" },
  { key: "actions", label: "" },
];

const COND_KINDS: { id: ConditionKind; label: string }[] = [
  { id: "value", label: "field is…" },
  { id: "changed", label: "field changed" },
  { id: "changed_to", label: "changed to…" },
  { id: "changed_from", label: "was (old)…" },
];

type TemplateOpt = { id: string; slug: string; name: string };

function fmtTime(s: string | null): string {
  if (!s) return "—";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString();
}

export function WorkflowTriggersSettings() {
  const [triggers, setTriggers] = useState<RegistryTrigger[]>([]);
  const [objects, setObjects] = useState<RegistryObject[]>([]);
  const [templates, setTemplates] = useState<TemplateOpt[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [liveHold, setLiveHold] = useState<{ name: string; approvalId: string } | null>(null);
  const [fObject, setFObject] = useState("all");
  const [fAction, setFAction] = useState("all");
  const [fMode, setFMode] = useState("all");
  const [editing, setEditing] = useState<BuilderForm | null>(null);
  const [testFor, setTestFor] = useState<RegistryTrigger | null>(null);
  const [liveFor, setLiveFor] = useState<RegistryTrigger | null>(null);
  const [busy, setBusy] = useState(false);
  const [historyFor, setHistoryFor] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [t, o] = await Promise.all([
        apiGet<{ triggers: RegistryTrigger[] }>("/cockpit/api/workflow-triggers"),
        apiGet<{ objects: RegistryObject[] }>("/cockpit/api/workflow-triggers/objects"),
      ]);
      setTriggers(t.triggers ?? []);
      setObjects(o.objects ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    apiGet<{ templates: TemplateOpt[] }>("/cockpit/api/workflows")
      .then((r) => setTemplates(r.templates ?? []))
      .catch(() => setTemplates([]));
  }, [load]);

  const visible = useMemo(
    () =>
      triggers.filter(
        (t) =>
          (fObject === "all" || t.object === fObject) &&
          (fAction === "all" || t.action_kind === fAction) &&
          (fMode === "all" || t.trigger_mode === fMode),
      ),
    [triggers, fObject, fAction, fMode],
  );

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    setLiveHold(null);
    try {
      await fn();
      setNotice(label);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const toggleEnabled = (t: RegistryTrigger) =>
    run(t.enabled ? "Turned off" : "Turned on", () =>
      apiSend(`/cockpit/api/workflow-triggers/${t.template_id}/enabled`, "POST", {
        enabled: !t.enabled,
      }),
    );

  const setMode = (t: RegistryTrigger, mode: "shadow_match" | "live") => {
    setBusy(true);
    setError(null);
    setNotice(null);
    setLiveHold(null);
    void (async () => {
      try {
        const res = await apiSend<{
          pending_approval?: boolean;
          approval_id?: string;
        }>(`/cockpit/api/workflow-triggers/${t.template_id}/mode`, "POST", { mode });
        if (res.pending_approval) {
          setLiveHold({
            name: t.name || t.slug,
            approvalId: res.approval_id ?? "",
          });
        } else {
          setNotice(mode === "live" ? "Trigger is live" : "Back to shadow");
        }
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    })();
  };

  function openEdit(t: RegistryTrigger) {
    setEditing(triggerToBuilder({ id: t.template_id, slug: t.slug, name: t.name }, t.trigger));
  }

  const empty = (
    <div className="wf-empty">
      <p>No triggers yet. New triggers start in shadow mode — they record matches, nothing runs.</p>
    </div>
  );

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Workflow triggers</h1>
          <p>
            Declarative DB-event triggers. New triggers start in <b>shadow</b>: matches are
            recorded, nothing executes until you go live.
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={() => void load()}>
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setEditing(emptyBuilderForm(objects[0]?.object ?? ""))}
          >
            + New trigger
          </button>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}
      {liveHold ? (
        <div className="muted">
          Go-live for <b>{liveHold.name}</b> is waiting on <a href="/approvals">Approvals</a>
          {liveHold.approvalId ? <> ({liveHold.approvalId})</> : null}. The trigger stays in shadow
          until that card is approved.
        </div>
      ) : null}
      {notice ? <div className="muted">{notice}</div> : null}

      <section className="settings-card jobs-filters">
        <label className="field">
          <span>Object</span>
          <select value={fObject} onChange={(e) => setFObject(e.target.value)}>
            <option value="all">all</option>
            {objects.map((o) => (
              <option key={o.object} value={o.object}>
                {o.object}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Action</span>
          <select value={fAction} onChange={(e) => setFAction(e.target.value)}>
            <option value="all">all</option>
            {ACTION_KINDS.map((a) => (
              <option key={a.id} value={a.id}>
                {a.id}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Mode</span>
          <select value={fMode} onChange={(e) => setFMode(e.target.value)}>
            <option value="all">all</option>
            <option value="shadow_match">shadow</option>
            <option value="live">live</option>
          </select>
        </label>
      </section>

      <section className="settings-card">
        <DataTable columns={COLUMNS} empty={triggers.length ? "No triggers match." : empty}>
          {visible.length === 0
            ? undefined
            : visible.map((t) => (
                <tr key={t.template_id} className="row-clickable" onClick={() => openEdit(t)}>
                  <td onClick={(e) => e.stopPropagation()}>
                    {/* A trigger IS its workflow template (`template_id`), so
                        the name opens that record rather than only this
                        page's edit modal (§2 "template not linked"). */}
                    <EntityRef
                      table="workflows"
                      id={t.template_id}
                      label={t.name || t.slug}
                      noGlyph
                    />
                  </td>
                  <td>
                    <code>{t.slug}</code>
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {/* §2: the desk was plain text on every trigger row. */}
                    {t.desk?.project_id ? (
                      <EntityRef
                        table="projects"
                        id={t.desk.project_id}
                        label={t.desk.name || undefined}
                        noGlyph
                      />
                    ) : (
                      (t.desk?.name ?? "—")
                    )}
                  </td>
                  <td>{t.object ?? "—"}</td>
                  <td>{(t.ops ?? []).join(", ") || "—"}</td>
                  <td>{t.action_kind ?? "—"}</td>
                  <td>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={t.enabled}
                      aria-label={`${t.enabled ? "Turn off" : "Turn on"} ${t.name || t.slug}`}
                      className="chip"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggleEnabled(t);
                      }}
                    >
                      {t.enabled ? "on" : "off"}
                    </button>
                  </td>
                  <td>
                    <span className={t.trigger_mode === "live" ? "chip chip-pr" : "chip"}>
                      {t.trigger_mode === "live" ? "live" : "shadow"}
                    </span>
                  </td>
                  <td title="started / shadow_match / skipped / failed">
                    {totalEvents(t.event_counts)
                      ? `${t.event_counts?.started ?? 0} / ${t.event_counts?.shadow_match ?? 0} / ${t.event_counts?.skipped ?? 0} / ${t.event_counts?.failed ?? 0}`
                      : "—"}
                  </td>
                  <td>{fmtTime(t.last_event_at)}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {t.last_toggle ? (
                      <>
                        <div>{lastChangeLabel(t.last_toggle)}</div>
                        <div className="muted">{fmtTime(t.last_toggle.at)}</div>
                      </>
                    ) : (
                      "—"
                    )}
                    <button
                      type="button"
                      className="btn"
                      aria-expanded={historyFor === t.template_id}
                      onClick={() => setHistoryFor(historyFor === t.template_id ? null : t.template_id)}
                    >
                      History
                    </button>
                    {historyFor === t.template_id ? <ToggleHistory templateId={t.template_id} /> : null}
                  </td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel="Edit"
                      onPrimary={() => openEdit(t)}
                      more={[
                        { label: "Test", onClick: () => setTestFor(t) },
                        {
                          label: t.enabled ? "Turn off" : "Turn on",
                          onClick: () => void toggleEnabled(t),
                        },
                        t.trigger_mode === "live"
                          ? { label: "Back to shadow", onClick: () => void setMode(t, "shadow_match") }
                          : { label: "Go live", onClick: () => setLiveFor(t) },
                      ]}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      </section>

      {editing ? (
        <TriggerEditor
          form={editing}
          objects={objects}
          templates={templates}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            setNotice("Saved (shadow until you go live)");
            await load();
          }}
        />
      ) : null}

      {testFor ? <TestPanel trigger={testFor} onClose={() => setTestFor(null)} /> : null}

      <Modal
        open={!!liveFor}
        title="Go live?"
        onClose={() => setLiveFor(null)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setLiveFor(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => {
                const t = liveFor;
                setLiveFor(null);
                if (t) void setMode(t, "live");
              }}
            >
              Request go-live
            </button>
          </>
        }
      >
        <p>
          This opens a Cockpit Approval for <b>{liveFor?.name}</b>. The trigger stays in shadow
          until that card is approved. Approving will {describeAction(liveFor?.action_kind)}{" "}
          on {liveFor?.object}. You can switch back to shadow at any time, but actions already taken
          are not undone.
        </p>
      </Modal>
    </>
  );
}

function TriggerEditor({
  form: initial,
  objects,
  templates,
  onClose,
  onSaved,
}: {
  form: BuilderForm;
  objects: RegistryObject[];
  templates: TemplateOpt[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [f, setF] = useState<BuilderForm>(initial);
  const [slugTouched, setSlugTouched] = useState(!!initial.id);
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [focus, setFocus] = useState<"title" | "summary" | "description" | "body" | "dedupe">("title");

  const obj = objects.find((o) => o.object === f.object);
  const cols = useMemo(() => (obj?.columns ?? []).filter((c) => c.matchable), [obj]);
  const patch = (p: Partial<BuilderForm>) => setF((s) => ({ ...s, ...p }));
  const patchParam = (p: Partial<BuilderForm["params"]>) =>
    setF((s) => ({ ...s, params: { ...s.params, ...p } }));
  const patchCond = (i: number, p: Partial<ConditionRow>) =>
    setF((s) => ({
      ...s,
      conditions: s.conditions.map((c, j) => (j === i ? { ...c, ...p } : c)),
    }));

  function insertChip(token: string) {
    if (focus === "dedupe") return patch({ dedupeKey: f.dedupeKey + token });
    const key = focus as "title" | "summary" | "description" | "body";
    if (f.actionKind === "approval_create" && key === "description") return;
    patchParam({ [key]: f.params[key] + token } as Partial<BuilderForm["params"]>);
  }

  async function save() {
    const errs = validateBuilder(f, objects);
    setErrors(errs.map((e) => `${e.path}: ${e.message}`));
    if (errs.length) return;
    setSaving(true);
    try {
      await apiSend("/cockpit/api/workflow-triggers", "POST", {
        slug: f.slug,
        name: f.name.trim(),
        template_id: f.id,
        trigger: builderToTrigger(f, obj?.columns ?? []),
      });
      await onSaved();
    } catch (e) {
      setErrors([e instanceof Error ? e.message : String(e)]);
    } finally {
      setSaving(false);
    }
  }

  const ak = f.actionKind;
  return (
    <Modal
      open
      size="wide"
      title={f.id ? `Edit trigger — ${f.name}` : "New trigger"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      {errors.length ? (
        <div className="error">
          {errors.map((e) => (
            <div key={e}>{e}</div>
          ))}
        </div>
      ) : null}

      <label className="field">
        <span>Name</span>
        <input
          value={f.name}
          onChange={(e) =>
            patch({
              name: e.target.value,
              ...(slugTouched ? {} : { slug: slugify(e.target.value) }),
            })
          }
        />
      </label>
      <label className="field">
        <span>Slug</span>
        <input
          value={f.slug}
          disabled={!!f.id}
          onChange={(e) => {
            setSlugTouched(true);
            patch({ slug: e.target.value });
          }}
        />
      </label>

      <h3 className="wf-trg-h">WHEN</h3>
      <label className="field">
        <span>Object</span>
        <select
          value={f.object}
          onChange={(e) => patch({ object: e.target.value, watchColumns: [], conditions: [] })}
        >
          <option value="">pick…</option>
          {objects.map((o) => (
            <option key={o.object} value={o.object}>
              {o.object}
              {o.hook_enabled ? "" : " (hook not enabled)"}
            </option>
          ))}
        </select>
      </label>
      <div className="field">
        <span>Ops</span>
        {(["insert", "update"] as const).map((o) => (
          <label key={o} className="wf-trg-inline">
            <input
              type="checkbox"
              checked={f.ops[o]}
              disabled={obj ? !obj.ops.includes(o) : false}
              onChange={(e) => patch({ ops: { ...f.ops, [o]: e.target.checked } })}
            />{" "}
            {o}
          </label>
        ))}
      </div>
      <div className="field">
        <span>Watch columns (update fires only when one of these changes)</span>
        <div className="wtb-chips">
          {cols.map((c) => {
            const on = f.watchColumns.includes(c.name);
            return (
              <button
                key={c.name}
                type="button"
                className="wtb-chip"
                aria-pressed={on}
                style={on ? { borderColor: "var(--accent)", background: "var(--accent-dim)" } : undefined}
                onClick={() =>
                  patch({
                    watchColumns: on
                      ? f.watchColumns.filter((w) => w !== c.name)
                      : [...f.watchColumns, c.name],
                  })
                }
              >
                {c.name}
              </button>
            );
          })}
        </div>
      </div>

      <div className="field">
        <span>Conditions (all must hold)</span>
        {f.conditions.map((c, i) => (
          <div className="wtb-cond" key={i}>
            <select
              aria-label="condition kind"
              value={c.kind}
              onChange={(e) => patchCond(i, { kind: e.target.value as ConditionKind })}
            >
              {COND_KINDS.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.label}
                </option>
              ))}
            </select>
            <select aria-label="column" value={c.col} onChange={(e) => patchCond(i, { col: e.target.value })}>
              <option value="">column…</option>
              {cols.map((col) => (
                <option key={col.name} value={col.name}>
                  {col.name}
                </option>
              ))}
            </select>
            {c.kind === "changed" ? (
              <span />
            ) : (
              <select aria-label="operator" value={c.op} onChange={(e) => patchCond(i, { op: e.target.value as ConditionRow["op"] })}>
                {TRIGGER_OPS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
            {c.kind === "changed" || c.op === "is_null" || c.op === "not_null" ? (
              <span />
            ) : (
              <input
                aria-label="value"
                value={c.value}
                placeholder="value (comma-separated for lists)"
                onChange={(e) => patchCond(i, { value: e.target.value })}
              />
            )}
            <button
              type="button"
              className="btn"
              aria-label="remove condition"
              onClick={() => patch({ conditions: f.conditions.filter((_, j) => j !== i) })}
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className="btn"
          onClick={() =>
            patch({
              conditions: [...f.conditions, { kind: "changed_to", col: "", op: "eq", value: "" }],
            })
          }
        >
          + Add condition
        </button>
        <p className="muted">
          e.g. <i>stage changed to Closed Won</i> = “changed to…”, column <code>stage</code>, is{" "}
          <code>Closed Won</code>.
        </p>
      </div>

      <label className="field">
        <span>Dedupe key (one action per distinct key)</span>
        <input
          value={f.dedupeKey}
          placeholder={defaultDedupeKey(f.slug)}
          onFocus={() => setFocus("dedupe")}
          onChange={(e) => patch({ dedupeKey: e.target.value })}
        />
      </label>
      <label className="wf-trg-inline">
        <input
          type="checkbox"
          checked={f.excludeLdGeneral}
          onChange={(e) => patch({ excludeLdGeneral: e.target.checked })}
        />{" "}
        Exclude LD / general rows
      </label>

      <h3 className="wf-trg-h">THEN</h3>
      <label className="field">
        <span>Action</span>
        <select
          value={ak}
          onChange={(e) => patch({ actionKind: e.target.value as BuilderForm["actionKind"] })}
        >
          {ACTION_KINDS.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </label>

      {ak !== "start_workflow" ? (
        <div className="wtb-chips" aria-label="template helpers">
          {["id", ...cols.map((c) => c.name)].map((n) => (
            <button type="button" key={n} className="wtb-chip" onClick={() => insertChip(chipToken(n))}>
              {chipToken(n)}
            </button>
          ))}
        </div>
      ) : null}

      {ak === "start_workflow" ? (
        <p className="muted">Starts this trigger&apos;s own workflow template when the event matches.</p>
      ) : null}

      {ak === "approval_create" ? (
        <label className="field">
          <span>Item type</span>
          <select value={f.params.item_type} onChange={(e) => patchParam({ item_type: e.target.value })}>
            {APPROVAL_ITEM_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {ak !== "start_workflow" ? (
        <label className="field">
          <span>Title template</span>
          <input
            value={f.params.title}
            onFocus={() => setFocus("title")}
            onChange={(e) => patchParam({ title: e.target.value })}
          />
        </label>
      ) : null}
      {ak === "approval_create" ? (
        <label className="field">
          <span>Summary template</span>
          <textarea
            rows={3}
            value={f.params.summary}
            onFocus={() => setFocus("summary")}
            onChange={(e) => patchParam({ summary: e.target.value })}
          />
        </label>
      ) : null}
      {ak === "approval_create" ? (
        <label className="field">
          <span>Advanced params (JSON: metadata, irac, on_approve)</span>
          <textarea
            rows={6}
            spellCheck={false}
            value={f.params.extra}
            onChange={(e) => patchParam({ extra: e.target.value })}
            placeholder='{"metadata":{"scope_of_work":"... {{name}}"}}'
          />
        </label>
      ) : null}
      {ak === "task_create" ? (
        <>
          <label className="field">
            <span>Description</span>
            <textarea
              rows={3}
              value={f.params.description}
              onFocus={() => setFocus("description")}
              onChange={(e) => patchParam({ description: e.target.value })}
            />
          </label>
          <label className="field">
            <span>Due in N days</span>
            <input
              inputMode="numeric"
              value={f.params.due_in_days}
              onChange={(e) => patchParam({ due_in_days: e.target.value })}
            />
          </label>
          <label className="field">
            <span>Priority</span>
            <select value={f.params.priority} onChange={(e) => patchParam({ priority: e.target.value })}>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : null}
      {ak === "notify" ? (
        <label className="field">
          <span>Body</span>
          <textarea
            rows={3}
            value={f.params.body}
            onFocus={() => setFocus("body")}
            onChange={(e) => patchParam({ body: e.target.value })}
          />
        </label>
      ) : null}

      {f.id ? <RecentEvents templateId={f.id} /> : null}
    </Modal>
  );
}

function ToggleHistory({ templateId }: { templateId: string }) {
  const [rows, setRows] = useState<TriggerToggle[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    apiGet<{ toggles: TriggerToggle[] }>(
      `/cockpit/api/workflow-triggers/${templateId}/toggles?limit=20`,
    )
      .then((r) => setRows(r.toggles ?? []))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, [templateId]);
  if (err) return <div className="error">{err}</div>;
  if (!rows) return <p className="muted">Loading…</p>;
  if (rows.length === 0) return <p className="muted">No changes recorded.</p>;
  return (
    <table className="data-table wf-trg-table">
      <thead>
        <tr>
          <th>When</th>
          <th>Who</th>
          <th>Via</th>
          <th>Change</th>
          <th>Note</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td>{fmtTime(r.at)}</td>
            <td>{toggleActor(r)}</td>
            <td>{r.via ?? "—"}</td>
            <td>{describeToggle(r)}</td>
            <td>{r.note ?? "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RecentEvents({ templateId }: { templateId: string }) {
  const [rows, setRows] = useState<TriggerEventRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    apiGet<{ events: TriggerEventRow[] }>(
      `/cockpit/api/workflow-triggers/${templateId}/events?limit=20`,
    )
      .then((r) => setRows(r.events ?? []))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, [templateId]);
  return (
    <>
      <h3 className="wf-trg-h">RECENT EVENTS</h3>
      {err ? <div className="error">{err}</div> : null}
      {rows && rows.length === 0 ? <p className="muted">No events yet.</p> : null}
      {rows && rows.length > 0 ? (
        <table className="data-table wf-trg-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Status</th>
              <th>Row</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{fmtTime(r.created_at)}</td>
                <td>{r.status}</td>
                <td>{r.row_id ?? "—"}</td>
                <td>{r.error || r.skip_reason || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </>
  );
}

function TestPanel({ trigger, onClose }: { trigger: RegistryTrigger; onClose: () => void }) {
  const [rowId, setRowId] = useState("");
  const [oldRaw, setOldRaw] = useState("");
  const [op, setOp] = useState<"insert" | "update">("update");
  const [res, setRes] = useState<TriggerTestResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function test() {
    setErr(null);
    setRes(null);
    const old = parseOldJson(oldRaw);
    if (!old.ok) return setErr(old.error);
    if (!rowId.trim()) return setErr("row id required");
    setBusy(true);
    try {
      setRes(
        await apiSend<TriggerTestResult>(
          `/cockpit/api/workflow-triggers/${trigger.template_id}/test`,
          "POST",
          { row_id: rowId.trim(), op, ...(old.value ? { old: old.value } : {}) },
        ),
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="wide"
      title={`Test — ${trigger.name}`}
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void test()}>
          {busy ? "Testing…" : "Run test"}
        </button>
      }
    >
      <p className="muted">Evaluates against a real {trigger.object} row. Nothing is executed.</p>
      <label className="field">
        <span>Row id</span>
        <input value={rowId} onChange={(e) => setRowId(e.target.value)} />
      </label>
      <label className="field">
        <span>Op</span>
        <select value={op} onChange={(e) => setOp(e.target.value as "insert" | "update")}>
          <option value="update">update</option>
          <option value="insert">insert</option>
        </select>
      </label>
      <label className="field">
        <span>Old row (optional JSON — for “changed” conditions)</span>
        <textarea rows={3} value={oldRaw} onChange={(e) => setOldRaw(e.target.value)} placeholder='{"stage": "Proposal"}' />
      </label>
      {err ? <div className="error">{err}</div> : null}
      {res ? (
        <div className={res.would_skip_ld_general ? "wtb-result wtb-warn" : "wtb-result"}>
          <b>{res.matched ? "Matched" : "Did not match"}</b>
          {res.reason ? ` — ${res.reason}` : ""}
          {res.would_skip_ld_general ? <div>Would be skipped by “exclude LD / general”.</div> : null}
          {res.dedupe_key ? <div>Dedupe key: <code>{res.dedupe_key}</code></div> : null}
          {res.action ? <pre>{JSON.stringify(res.action, null, 2)}</pre> : null}
          {res.rendered_input ? <pre>{JSON.stringify(res.rendered_input, null, 2)}</pre> : null}
        </div>
      ) : null}
    </Modal>
  );
}
