"use client";

import { useCallback, useEffect, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { CalendarBriefCheck } from "@/components/CalendarBriefCheck";
import { EntityRef } from "@/components/EntityRef";
import { WorkflowStepTaskEditor } from "@/components/WorkflowStepTaskEditor";
import { WorkflowTriggerSection } from "@/components/WorkflowTriggerSection";
import { ApiRequestError, apiGet, apiSend } from "@/lib/api/client";
import type { AgentRuntime } from "@/lib/cbmain";
import type { ProjectListItem } from "@/lib/projects";
import {
  WORKFLOW_STARTERS,
  describeFilter,
  liveStateFromRow,
  missingAgent,
  notifyWorkflowsChanged,
  parseWorkflowDrawerId,
  rowFromLiveState,
  slugFromName,
  starterClientKey,
  starterFilter,
  starterStep,
  type WorkflowStarterId,
} from "@/lib/workflowSetup";
import {
  emptyTriggerForm,
  formFromTrigger,
  presetTriggerForm,
  triggerFromForm,
  validateTriggerClientSide,
  type InputSchemaJson,
  type TriggerError,
  type TriggerForm,
  type TriggerJson,
} from "@/lib/workflowTrigger";
import {
  normalizeWorkflowStep,
  type TaskTagOption,
  type WorkflowActivityFilter,
  type WorkflowTemplateDetail,
  type WorkflowTemplateStep,
} from "@/lib/workflows";

type DeskOption = { id: string; name: string };
type LiveState = "draft" | "active" | "paused";

function csv(values: string[] | undefined): string {
  return (values ?? []).join(", ");
}

function fromCsv(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function applyFilterToFields(
  f: WorkflowActivityFilter | null,
  set: {
    setHasFilter: (v: boolean) => void;
    setFilterOn: (v: string) => void;
    setMatchType: (v: string) => void;
    setMatchSource: (v: string) => void;
    setTimed: (v: boolean) => void;
    setNotStatus: (v: string) => void;
    setAttendeeMin: (v: string) => void;
    setWithinDays: (v: string) => void;
    setTitlePatterns: (v: string) => void;
  },
) {
  set.setHasFilter(Boolean(f));
  set.setFilterOn(f?.on || "activities.insert_or_update");
  const t = f?.match?.type || "calendar_event";
  set.setMatchType(t);
  set.setMatchSource(f?.match?.source || "");
  set.setTimed(t === "meeting_note" ? Boolean(f?.match?.timed) : f?.match?.timed !== false);
  set.setNotStatus(csv(f?.match?.not_status));
  set.setAttendeeMin(String(f?.match?.attendee_count_gte ?? 1));
  set.setWithinDays(String(f?.match?.occurred_at_within_days ?? 14));
  set.setTitlePatterns((f?.exclude?.title_patterns ?? []).join("\n"));
}

export function WorkflowEditor({ drawerId }: { drawerId: string }) {
  const drawer = useEntityDrawerOptional();
  const parsed = parseWorkflowDrawerId(drawerId);
  const [desks, setDesks] = useState<DeskOption[]>([]);
  const [templateDeskNames, setTemplateDeskNames] = useState<Record<string, string>>({});
  const [runtimes, setRuntimes] = useState<AgentRuntime[]>([]);
  const [tags, setTags] = useState<TaskTagOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(parsed.kind === "edit");
  const [detail, setDetail] = useState<WorkflowTemplateDetail | null>(null);
  const [savedId, setSavedId] = useState<string | null>(parsed.id);

  const [name, setName] = useState(
    parsed.kind === "create" ? "New workflow" : "",
  );
  const [slug, setSlug] = useState(
    parsed.kind === "create" ? slugFromName("New workflow") : "",
  );
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [live, setLive] = useState<LiveState>("draft");
  const [starter, setStarter] = useState<WorkflowStarterId>("blank");
  const [hasFilter, setHasFilter] = useState(false);
  const [filterOn, setFilterOn] = useState("activities.insert_or_update");
  const [matchType, setMatchType] = useState("calendar_event");
  const [matchSource, setMatchSource] = useState("");
  const [timed, setTimed] = useState(true);
  const [notStatus, setNotStatus] = useState("cancelled");
  const [attendeeMin, setAttendeeMin] = useState("1");
  const [withinDays, setWithinDays] = useState("14");
  const [titlePatterns, setTitlePatterns] = useState("");
  const [clientKey, setClientKey] = useState("");
  const [steps, setSteps] = useState<WorkflowTemplateStep[]>([
    starterStep("blank", 1, parsed.kind === "create" ? "New workflow" : ""),
  ]);
  const [triggerForm, setTriggerForm] = useState<TriggerForm>(emptyTriggerForm());
  const [triggerMode, setTriggerMode] = useState<string | null>(null);
  const [triggerErrors, setTriggerErrors] = useState<TriggerError[]>([]);
  const [homeDeskId, setHomeDeskId] = useState(parsed.projectId ?? "");

  const creating = parsed.kind === "create" && !savedId;
  const templateId = savedId || parsed.id;

  const applyStarter = useCallback(
    (id: WorkflowStarterId, keepName: boolean) => {
      const spec = WORKFLOW_STARTERS.find((s) => s.id === id);
      setStarter(id);
      const nextName = keepName && name.trim() ? name : spec?.defaultName || "";
      if (!keepName || !name.trim()) setName(nextName);
      if (!slugTouched) setSlug(slugFromName(nextName));
      applyFilterToFields(starterFilter(id), {
        setHasFilter,
        setFilterOn,
        setMatchType,
        setMatchSource,
        setTimed,
        setNotStatus,
        setAttendeeMin,
        setWithinDays,
        setTitlePatterns,
      });
      setClientKey(starterClientKey(id));
      setTriggerForm((cur) => ({
        // Calendar tasks come from the filter. A second, unused trigger only confuses (T#######).
        ...presetTriggerForm(id === "calendar_brief" ? "blank" : id),
        engine: cur.engine,
        flowSlug: cur.flowSlug,
      }));
      setSteps([starterStep(id, 1, nextName)]);
    },
    [name, slugTouched],
  );

  useEffect(() => {
    void (async () => {
      try {
        const [projects, rt, wf] = await Promise.all([
          apiGet<{ projects: ProjectListItem[] }>("/cockpit/api/projects"),
          apiGet<{ runtimes: AgentRuntime[] }>("/cockpit/api/runtimes?all=1"),
          apiGet<{
            task_tags?: TaskTagOption[];
            templates?: Array<{
              project_id: string | null;
              project_name: string | null;
              project_slug: string | null;
            }>;
          }>("/cockpit/api/workflows"),
        ]);
        const deskOpts = (projects.projects ?? [])
          .map((p) => ({ id: p.id, name: p.name || p.slug || p.id }))
          .sort((a, b) => a.name.localeCompare(b.name));
        setDesks(deskOpts);
        // T####### — the projects list can omit a desk the session still owns a
        // workflow on (e.g. Operations); the template list carries its name.
        const names: Record<string, string> = {};
        for (const t of wf.templates ?? []) {
          const label = t.project_name || t.project_slug;
          if (t.project_id && label) names[t.project_id] = label;
        }
        setTemplateDeskNames(names);
        setRuntimes(rt.runtimes ?? []);
        if (wf.task_tags?.length) setTags(wf.task_tags);
        setHomeDeskId((cur) => cur || parsed.projectId || deskOpts[0]?.id || "");
      } catch {
        /* lists stay empty; save still validates desk */
      }
    })();
  }, [parsed.projectId]);

  useEffect(() => {
    if (parsed.kind !== "edit" || !parsed.id) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void apiGet<WorkflowTemplateDetail & { ok: true }>(
      `/cockpit/api/workflows/${parsed.id}`,
    )
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
        setName(res.template.name);
        setSlug(res.template.slug);
        setSlugTouched(true);
        setDescription(res.template.description ?? "");
        setLive(liveStateFromRow(res.template.status, res.template.enabled));
        applyFilterToFields(res.filter, {
          setHasFilter,
          setFilterOn,
          setMatchType,
          setMatchSource,
          setTimed,
          setNotStatus,
          setAttendeeMin,
          setWithinDays,
          setTitlePatterns,
        });
        setClientKey(String(res.template.metadata?.client_key ?? ""));
        setTriggerForm(
          formFromTrigger(
            (res.template.trigger as TriggerJson | null) ?? null,
            (res.template.input_schema as InputSchemaJson | null) ?? null,
            res.template.engine,
            res.template.flow_slug,
          ),
        );
        setTriggerMode(res.template.trigger_mode ?? null);
        setSteps(
          res.steps.length
            ? res.steps.map((s, i) => normalizeWorkflowStep(s, s.position || i + 1))
            : [starterStep("blank", 1, res.template.name)],
        );
        setHomeDeskId(res.template.project_id);
        if (res.available_tags?.length) setTags(res.available_tags);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // Load once per drawer id — starter apply is local after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed.kind, parsed.id]);

  function buildFilter(): WorkflowActivityFilter | null {
    if (!hasFilter) return null;
    const type = matchType.trim() || "calendar_event";
    const days = Number(withinDays);
    const min = Number(attendeeMin);
    const match: NonNullable<WorkflowActivityFilter["match"]> = { type };
    if (matchSource.trim()) match.source = matchSource.trim();
    if (type !== "meeting_note") {
      match.timed = timed;
      match.not_status = fromCsv(notStatus);
      match.attendee_count_gte = Number.isFinite(min) ? min : 1;
      match.occurred_at_within_days = Number.isFinite(days) ? days : 14;
    }
    return {
      on: filterOn.trim() || "activities.insert_or_update",
      match,
      exclude: { title_patterns: fromCsv(titlePatterns) },
    };
  }

  function onNameChange(next: string) {
    setName(next);
    if (creating && !slugTouched) setSlug(slugFromName(next));
  }

  function pickStarter(id: WorkflowStarterId) {
    const currentDefault =
      WORKFLOW_STARTERS.find((s) => s.id === starter)?.defaultName || "";
    const keepName =
      Boolean(name.trim()) &&
      name.trim() !== currentDefault &&
      name.trim() !== "New workflow";
    applyStarter(id, keepName);
  }

  async function save(nextLive?: LiveState) {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("name required");
      return;
    }
    const desk = homeDeskId.trim();
    if (creating && !desk) {
      setError("desk required");
      return;
    }
    const localErrors = validateTriggerClientSide(triggerForm);
    setTriggerErrors(localErrors);
    if (localErrors.length) {
      setError("Trigger has errors — see the Trigger section.");
      return;
    }
    if ((nextLive ?? live) === "active" && missingAgent(buildFilter(), steps)) {
      setError("Choose an agent under Assignee first.");
      return;
    }
    const { trigger, input_schema } = triggerFromForm(triggerForm);
    setBusy(true);
    setError(null);
    setNotice(null);
    const state = rowFromLiveState(nextLive ?? live);
    const payload = {
      name: trimmed,
      description: description.trim() || null,
      enabled: state.enabled,
      status: state.status,
      filter: buildFilter(),
      client_key: clientKey.trim() || null,
      trigger,
      input_schema,
      engine: triggerForm.engine,
      flow_slug:
        triggerForm.engine === "pgflow" ? triggerForm.flowSlug.trim() || null : null,
      steps: steps.map((s, i) => ({ ...s, position: i + 1 })),
    };
    try {
      if (creating) {
        const res = await apiSend<{
          ok: true;
          template?: { id?: string };
          demoted_to_draft?: boolean;
        }>("/cockpit/api/workflows", "POST", {
          ...payload,
          slug: slug.trim() || slugFromName(trimmed),
          project_id: desk,
        });
        const newId = res.template?.id;
        notifyWorkflowsChanged();
        setNotice("Created.");
        if (newId) {
          setSavedId(newId);
          drawer?.openEntity("workflows", newId, { replace: true });
        }
        return;
      }
      if (!templateId) return;
      const res = await apiSend<{ ok: true; demoted_to_draft?: boolean }>(
        `/cockpit/api/workflows/${templateId}`,
        "PATCH",
        payload,
      );
      notifyWorkflowsChanged();
      if (res.demoted_to_draft) {
        setLive("draft");
        setNotice(
          "Saved. Step targeting changed — demoted to draft. Set Live to fire again.",
        );
      } else {
        if (nextLive) setLive(nextLive);
        setNotice("Saved.");
      }
    } catch (e) {
      // 400 trigger_invalid carries errors[] from workflow_template_validate_trigger.
      const serverErrors =
        e instanceof ApiRequestError ? e.errors : undefined;
      if (serverErrors?.length) {
        setTriggerErrors(serverErrors);
        setError("Trigger has errors — see the Trigger section.");
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setBusy(false);
    }
  }

  function updateStep(idx: number, patch: Partial<WorkflowTemplateStep>) {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  }

  if (loading) return <p className="task-desc">Fetching workflow…</p>;

  const filterPreview = describeFilter(hasFilter ? buildFilter() : null);
  const calendar = hasFilter && matchType.trim() === "calendar_event";
  const dayAndGuestFields = (
    <>
      <label className="field">
        <span>Days ahead</span>
        <input type="number" min={1} max={60} value={withinDays} onChange={(e) => setWithinDays(e.target.value)} />
      </label>
      <label className="field">
        <span>Guests, at least</span>
        <input type="number" min={0} value={attendeeMin} onChange={(e) => setAttendeeMin(e.target.value)} />
      </label>
    </>
  );
  const titleField = (
    <label className="field">
      <span>Leave out titles that contain (one per line)</span>
      <textarea rows={3} value={titlePatterns} onChange={(e) => setTitlePatterns(e.target.value)} />
    </label>
  );

  return (
    <form
      className="form wf-editor wf-editor-drawer"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h3 className="wf-editor-title">
        {creating ? "New workflow" : name || "Edit workflow"}
      </h3>
      <p className="hint">
        Name + desk + a starter. Filter and extra task fields stay collapsed.
      </p>
      {error ? <div className="error">{error}</div> : null}
      {notice ? <p className="hint">{notice}</p> : null}

      <label className="field">
        <span>Name</span>
        <input
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          required
          autoFocus={creating}
          placeholder="e.g. Calendar brief"
        />
      </label>

      {creating ? (
        <label className="field">
          <span>Desk</span>
          <select
            value={homeDeskId}
            onChange={(e) => setHomeDeskId(e.target.value)}
            required
          >
            <option value="">Select desk…</option>
            {desks.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="hint">
          Desk:{" "}
          {homeDeskId ? (
            <EntityRef
              table="projects"
              id={homeDeskId}
              label={
                desks.find((d) => d.id === homeDeskId)?.name ||
                templateDeskNames[homeDeskId] ||
                undefined
              }
            />
          ) : (
            "—"
          )}
        </p>
      )}

      {creating ? (
        <div className="field">
          <span>Starter</span>
          <div className="wf-starters" role="radiogroup" aria-label="Starter">
            {WORKFLOW_STARTERS.map((s) => (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={starter === s.id}
                className={starter === s.id ? "wf-starter is-on" : "wf-starter"}
                onClick={() => pickStarter(s.id)}
              >
                <strong>{s.label}</strong>
                <span>{s.blurb}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <p className="wf-when">{filterPreview}</p>

      {calendar ? (
        <>
          <h4 className="project-work-section-title">Which meetings</h4>
          <div className="form-row">{dayAndGuestFields}</div>
          {titleField}
          {templateId ? (
            <CalendarBriefCheck templateId={templateId} />
          ) : (
            <p className="hint">Save the draft, then test it on your own meetings.</p>
          )}
        </>
      ) : null}

      <label className="field">
        <span>State</span>
        <select
          value={live}
          onChange={(e) => setLive(e.target.value as LiveState)}
        >
          <option value="draft">draft — saved, not firing</option>
          <option value="active">live — fires on match</option>
          <option value="paused">paused</option>
        </select>
      </label>

      <h4 className="project-work-section-title">Tasks to create</h4>
      {steps.map((s, idx) => (
        <WorkflowStepTaskEditor
          key={s.id || `new-${idx}`}
          step={s}
          index={idx}
          homeProjectId={homeDeskId}
          runtimes={runtimes}
          tags={tags}
          compact
          onChange={(patch) => updateStep(idx, patch)}
          onRemove={() => setSteps((prev) => prev.filter((_, i) => i !== idx))}
          canRemove={steps.length > 1}
        />
      ))}
      <button
        type="button"
        className="linkish"
        onClick={() =>
          setSteps((prev) => [
            ...prev,
            starterStep("blank", prev.length + 1, ""),
          ])
        }
      >
        Add task
      </button>

      {/* Says "nothing launches", which is not true for a workflow that runs from the filter. */}
      {calendar && !triggerForm.declared ? null : (
        <WorkflowTriggerSection
          form={triggerForm}
          onChange={(next) => {
            setTriggerForm(next);
            setTriggerErrors([]);
          }}
          slug={slug}
          templateId={creating ? null : templateId}
          triggerMode={triggerMode}
          errors={triggerErrors}
        />
      )}

      <details className="wf-advanced">
        <summary>Advanced — slug, filter, tokens</summary>
        <label className="field">
          <span>Slug</span>
          <input
            value={slug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value);
            }}
            disabled={!creating}
            pattern="[a-z0-9][a-z0-9_\-]*"
            placeholder="auto from name"
          />
        </label>
        <label className="field">
          <span>Description</span>
          <textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <label className="field">
          <span>
            <input
              type="checkbox"
              checked={hasFilter}
              onChange={(e) => setHasFilter(e.target.checked)}
            />{" "}
            Activity filter (row → mint)
          </span>
        </label>
        {hasFilter ? (
          <>
            <p className="hint">
              Typed keys only. Calendar uses days/attendees/timed. Notion
              extract uses type=meeting_note. Task body tokens:{" "}
              <code>{"{{notion_page_id}}"}</code>{" "}
              <code>{"{{activity_id}}"}</code>{" "}
              <code>{"{{event_id}}"}</code> <code>{"{{summary}}"}</code>.
            </p>
            {calendar ? null : <div className="form-row">{dayAndGuestFields}</div>}
            <div className="form-row">
              <label className="field">
                <span>Type</span>
                <input
                  value={matchType}
                  onChange={(e) => setMatchType(e.target.value)}
                  placeholder="calendar_event or meeting_note"
                />
              </label>
              <label className="field">
                <span>Source</span>
                <input
                  value={matchSource}
                  onChange={(e) => setMatchSource(e.target.value)}
                  placeholder="optional: notion, google_calendar"
                />
              </label>
              <label className="field">
                <span>Timed</span>
                <select
                  value={timed ? "yes" : "no"}
                  onChange={(e) => setTimed(e.target.value === "yes")}
                >
                  <option value="yes">timed only</option>
                  <option value="no">any</option>
                </select>
              </label>
            </div>
            <label className="field">
              <span>Skip statuses</span>
              <input
                value={notStatus}
                onChange={(e) => setNotStatus(e.target.value)}
                placeholder="cancelled"
              />
            </label>
            {calendar ? null : titleField}
            <label className="field">
              <span>Idempotency key</span>
              <input
                value={clientKey}
                onChange={(e) => setClientKey(e.target.value)}
                placeholder="notion:{{source_id}} or brief:{{event_id}}"
              />
            </label>
          </>
        ) : null}
      </details>

      <div className="card actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Saving…" : creating ? "Create draft" : "Save"}
        </button>
        {creating ? (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void save("active")}
          >
            Create + live
          </button>
        ) : null}
        {detail?.template.updated_at ? (
          <span className="hint">
            updated {new Date(detail.template.updated_at).toLocaleString()}
          </span>
        ) : null}
      </div>
    </form>
  );
}
