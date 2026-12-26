"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  INPUT_TYPES,
  TRIGGER_MAX_PREDICATES,
  TRIGGER_OBJECTS,
  TRIGGER_OPS,
  callableDoors,
  columnsFor,
  curlSnippet,
  mcpSnippet,
  presetTriggerForm,
  sampleInput,
  triggerModeInfo,
  triggerPath,
  type DryRunResult,
  type EventOp,
  type InputFieldType,
  type InputRow,
  type PredicateRow,
  type TriggerEngine,
  type TriggerError,
  type TriggerEventRow,
  type TriggerForm,
  type TriggerOp,
  type TriggerPresetId,
} from "@/lib/workflowTrigger";

const NO_VALUE: TriggerOp[] = ["is_null", "not_null"];

const PRESETS: { id: TriggerPresetId; label: string }[] = [
  { id: "blank", label: "Blank" },
  { id: "calendar_brief", label: "Calendar brief" },
  { id: "notion_extract", label: "Notion extract" },
];

function PredicateRows({
  label,
  object,
  mode,
  rows,
  onMode,
  onChange,
  otherCount,
}: {
  label: string;
  object: string;
  mode: "all" | "any";
  rows: PredicateRow[];
  onMode: (m: "all" | "any") => void;
  onChange: (rows: PredicateRow[]) => void;
  otherCount: number;
}) {
  const cols = columnsFor(object);
  const atCap = rows.length + otherCount >= TRIGGER_MAX_PREDICATES;
  const patch = (i: number, p: Partial<PredicateRow>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="field wf-trg-group">
      <span>
        {label}{" "}
        <select
          aria-label={`${label} mode`}
          value={mode}
          onChange={(e) => onMode(e.target.value as "all" | "any")}
        >
          <option value="all">all of</option>
          <option value="any">any of</option>
        </select>
      </span>
      {rows.map((r, i) => (
        <div className="wf-trg-row" key={i}>
          <select
            aria-label="column"
            value={r.col}
            onChange={(e) => patch(i, { col: e.target.value })}
          >
            <option value="">column…</option>
            {cols.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
                {c.virtual ? " (computed)" : ""}
              </option>
            ))}
          </select>
          <select
            aria-label="operator"
            value={r.op}
            onChange={(e) => patch(i, { op: e.target.value as TriggerOp })}
          >
            {TRIGGER_OPS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
          {NO_VALUE.includes(r.op) ? (
            <span className="hint">—</span>
          ) : (
            <input
              aria-label="value"
              value={r.value}
              onChange={(e) => patch(i, { value: e.target.value })}
              placeholder={
                ["in", "nin", "matches_any"].includes(r.op)
                  ? "a, b, c"
                  : "value"
              }
            />
          )}
          <button
            type="button"
            className="linkish"
            aria-label="remove predicate"
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className="linkish"
        disabled={atCap}
        onClick={() => onChange([...rows, { col: "", op: "eq", value: "" }])}
      >
        + add{atCap ? ` (max ${TRIGGER_MAX_PREDICATES})` : ""}
      </button>
    </div>
  );
}

export function WorkflowTriggerSection({
  form,
  onChange,
  slug,
  templateId,
  triggerMode,
  errors,
}: {
  form: TriggerForm;
  onChange: (next: TriggerForm) => void;
  slug: string;
  templateId: string | null;
  triggerMode: string | null;
  /** Local + server (`errors[]` from workflow_template_validate_trigger). */
  errors: TriggerError[];
}) {
  const set = (p: Partial<TriggerForm>) => onChange({ ...form, ...p });
  const mode = triggerModeInfo(triggerMode);
  const doors = callableDoors(form);
  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://<cockpit>";

  const [sample, setSample] = useState("{\n  \n}");
  const [dry, setDry] = useState<DryRunResult | null>(null);
  const [dryErr, setDryErr] = useState<string | null>(null);
  const [dryBusy, setDryBusy] = useState(false);
  const [events, setEvents] = useState<TriggerEventRow[] | null>(null);
  const [eventsErr, setEventsErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const loadEvents = useCallback(async () => {
    if (!templateId) return;
    try {
      const res = await apiGet<{ events: TriggerEventRow[] }>(
        `/cockpit/api/workflows/${templateId}/trigger/events?limit=20`,
      );
      setEvents(res.events ?? []);
      setEventsErr(null);
    } catch (e) {
      setEventsErr(e instanceof Error ? e.message : String(e));
    }
  }, [templateId]);

  useEffect(() => {
    if (form.declared) void loadEvents();
  }, [form.declared, loadEvents]);

  async function runDry() {
    if (!templateId) return;
    setDryBusy(true);
    setDry(null);
    setDryErr(null);
    try {
      const row = JSON.parse(sample) as unknown;
      const res = await apiSend<DryRunResult & { ok: true }>(
        `/cockpit/api/workflows/${templateId}/trigger/dry-run`,
        "POST",
        { sample_row: row },
      );
      setDry(res);
    } catch (e) {
      setDryErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDryBusy(false);
    }
  }

  async function copy(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      /* clipboard unavailable — text stays selectable */
    }
  }

  const patchInput = (i: number, p: Partial<InputRow>) =>
    set({ inputs: form.inputs.map((r, j) => (j === i ? { ...r, ...p } : r)) });

  const obj = TRIGGER_OBJECTS.find((o) => o.object === form.object);
  const failed = (events ?? []).filter(
    (e) => e.status === "failed" || e.status === "dead",
  ).length;
  const curl = curlSnippet(slug, form, origin);
  const mcp = mcpSnippet(slug, form);

  return (
    <section className="wf-trigger" aria-label="Trigger">
      <h4 className="project-work-section-title">
        Trigger{" "}
        <span
          className={`wf-badge wf-badge-${mode.tone}`}
          title={mode.hint}
          data-testid="trigger-mode-badge"
        >
          {mode.label}
        </span>
      </h4>
      {mode.tone === "shadow" ? (
        <p className="hint">{mode.hint}</p>
      ) : null}

      <label className="field">
        <span>Preset (seeds the form; replaces current trigger)</span>
        <select
          value=""
          onChange={(e) => {
            if (!e.target.value) return;
            const seeded = presetTriggerForm(e.target.value as TriggerPresetId);
            onChange({ ...seeded, engine: form.engine, flowSlug: form.flowSlug });
          }}
        >
          <option value="">Choose a preset…</option>
          {PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>
          <input
            type="checkbox"
            checked={form.declared}
            onChange={(e) => set({ declared: e.target.checked })}
          />{" "}
          Declare a trigger
        </span>
      </label>

      {errors.length ? (
        <ul className="error" role="alert">
          {errors.map((er, i) => (
            <li key={i}>
              <code>{er.path}</code> {er.message}
            </li>
          ))}
        </ul>
      ) : null}

      {form.declared ? (
        <>
          <h5 className="wf-trg-h">WHEN</h5>
          <label className="field">
            <span>Kind</span>
            <select
              value={form.kind}
              onChange={(e) => set({ kind: e.target.value as "db_event" | "manual" })}
            >
              <option value="db_event">DB event</option>
              <option value="manual">Manual (API / MCP only)</option>
            </select>
          </label>

          {form.kind === "db_event" ? (
            <>
              <div className="form-row">
                <label className="field">
                  <span>Event</span>
                  <select
                    value={form.object}
                    onChange={(e) => set({ object: e.target.value })}
                  >
                    {TRIGGER_OBJECTS.map((o) => (
                      <option key={o.object} value={o.object}>
                        {o.object}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="field">
                  <span>on</span>
                  {(obj?.ops ?? ["insert", "update"]).map((op: EventOp) => (
                    <label key={op} className="wf-trg-inline">
                      <input
                        type="checkbox"
                        checked={form.ops[op]}
                        onChange={(e) =>
                          set({ ops: { ...form.ops, [op]: e.target.checked } })
                        }
                      />{" "}
                      {op}
                    </label>
                  ))}
                </div>
              </div>
              <label className="field">
                <span>Watch columns (optional, UPDATE OF)</span>
                <input
                  value={form.watchColumns}
                  onChange={(e) => set({ watchColumns: e.target.value })}
                  placeholder="extraction_run_id, source, type"
                />
              </label>
              <PredicateRows
                label="Only if"
                object={form.object}
                mode={form.matchMode}
                rows={form.match}
                onMode={(m) => set({ matchMode: m })}
                onChange={(rows) => set({ match: rows })}
                otherCount={form.exclude.length}
              />
              <PredicateRows
                label="Unless"
                object={form.object}
                mode={form.excludeMode}
                rows={form.exclude}
                onMode={(m) => set({ excludeMode: m })}
                onChange={(rows) => set({ exclude: rows })}
                otherCount={form.match.length}
              />
              <label className="field">
                <span>Dedupe key (one run per key)</span>
                <input
                  value={form.dedupeKey}
                  onChange={(e) => set({ dedupeKey: e.target.value })}
                  placeholder="notion:{{source_id}}"
                />
              </label>
            </>
          ) : null}
        </>
      ) : null}

      <h5 className="wf-trg-h">INPUT</h5>
      <p className="hint">
        Required when called via API / MCP. “From event” maps a DB-event column
        into the input (<code>{"{{col}}"}</code>, <code>{"{{old.col}}"}</code>{" "}
        or a literal).
      </p>
      <table className="wf-trg-table">
        <thead>
          <tr>
            <th>name</th>
            <th>type</th>
            <th>req</th>
            <th>from event</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {form.inputs.map((r, i) => (
            <tr key={i}>
              <td>
                <input
                  aria-label="input name"
                  value={r.name}
                  onChange={(e) => patchInput(i, { name: e.target.value })}
                />
              </td>
              <td>
                <select
                  aria-label="input type"
                  value={r.type}
                  onChange={(e) =>
                    patchInput(i, { type: e.target.value as InputFieldType })
                  }
                >
                  {INPUT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <input
                  type="checkbox"
                  aria-label="required"
                  checked={r.required}
                  onChange={(e) => patchInput(i, { required: e.target.checked })}
                />
              </td>
              <td>
                <input
                  aria-label="from event"
                  value={r.from}
                  disabled={form.kind === "manual"}
                  onChange={(e) => patchInput(i, { from: e.target.value })}
                  placeholder="{{source_id}}"
                />
              </td>
              <td>
                <button
                  type="button"
                  className="linkish"
                  onClick={() =>
                    set({ inputs: form.inputs.filter((_, j) => j !== i) })
                  }
                >
                  remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button
        type="button"
        className="linkish"
        onClick={() =>
          set({
            inputs: [
              ...form.inputs,
              { name: "", type: "string", required: false, from: "" },
            ],
          })
        }
      >
        + field
      </button>

      <h5 className="wf-trg-h">RUN</h5>
      <div className="form-row">
        <label className="field">
          <span>Engine</span>
          <select
            value={form.engine}
            onChange={(e) => set({ engine: e.target.value as TriggerEngine })}
          >
            <option value="classic">Task chain (classic)</option>
            <option value="pgflow">PG Flow</option>
          </select>
        </label>
        {form.engine === "pgflow" ? (
          <label className="field">
            <span>Flow slug</span>
            <input
              value={form.flowSlug}
              onChange={(e) => set({ flowSlug: e.target.value })}
              placeholder="extract_notion_meeting"
            />
          </label>
        ) : null}
      </div>

      <div className="wf-trg-callable" aria-label="Callable via">
        <strong>Callable via:</strong>{" "}
        <span className={doors.db ? "wf-door on" : "wf-door"}>DB event</span>{" "}
        <span className={doors.api ? "wf-door on" : "wf-door"}>API</span>{" "}
        <span className={doors.mcp ? "wf-door on" : "wf-door"}>MCP</span>
        {doors.api ? (
          <>
            <pre className="wf-trg-code">{`POST ${triggerPath(slug)}`}</pre>
            <button
              type="button"
              className="linkish"
              onClick={() => void copy("curl", curl)}
            >
              {copied === "curl" ? "copied" : "copy curl"}
            </button>{" "}
            <button
              type="button"
              className="linkish"
              onClick={() => void copy("mcp", mcp)}
            >
              {copied === "mcp" ? "copied" : "copy MCP"}
            </button>
            <pre className="wf-trg-code">{mcp}</pre>
          </>
        ) : (
          <p className="hint">Declare a trigger or inputs to enable the doors.</p>
        )}
      </div>

      <details className="wf-advanced">
        <summary>Test with sample row</summary>
        <p className="hint">
          Evaluates the <em>saved</em> trigger against a row; nothing is
          enqueued. Save first after editing.
        </p>
        <textarea
          rows={6}
          aria-label="sample row json"
          value={sample}
          onChange={(e) => setSample(e.target.value)}
          placeholder={JSON.stringify(sampleInput(form), null, 2)}
        />
        <button
          type="button"
          className="btn"
          disabled={!templateId || dryBusy}
          onClick={() => void runDry()}
        >
          {dryBusy ? "Testing…" : templateId ? "Test" : "Save first"}
        </button>
        {dryErr ? <div className="error">{dryErr}</div> : null}
        {dry ? (
          <div data-testid="dry-run-result">
            <p>
              <strong>{dry.matched ? "Would start" : "Skipped"}</strong>
              {dry.reason ? ` — ${dry.reason}` : ""}
            </p>
            {dry.resolved_input ? (
              <pre className="wf-trg-code">
                {JSON.stringify(dry.resolved_input, null, 2)}
              </pre>
            ) : null}
          </div>
        ) : null}
      </details>

      <details className="wf-advanced">
        <summary>
          Recent triggers{events ? ` (${events.length})` : ""}
          {failed ? ` · ${failed} failed` : ""}
        </summary>
        {!templateId ? (
          <p className="hint">Save the workflow to see trigger events.</p>
        ) : (
          <>
            <button type="button" className="linkish" onClick={() => void loadEvents()}>
              refresh
            </button>
            {eventsErr ? <div className="error">{eventsErr}</div> : null}
            {events && events.length === 0 ? (
              <p className="hint">No trigger events yet.</p>
            ) : null}
            {events?.length ? (
              <table className="wf-trg-table">
                <thead>
                  <tr>
                    <th>when</th>
                    <th>src</th>
                    <th>status</th>
                    <th>detail</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((ev) => (
                    <tr key={ev.id}>
                      <td>{new Date(ev.created_at).toLocaleString()}</td>
                      <td>
                        {ev.trigger_source}
                        {ev.op ? `/${ev.op}` : ""}
                      </td>
                      <td>{ev.status}</td>
                      <td>
                        {ev.skip_reason || ev.error || ev.dedupe_key || ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </>
        )}
      </details>
    </section>
  );
}
