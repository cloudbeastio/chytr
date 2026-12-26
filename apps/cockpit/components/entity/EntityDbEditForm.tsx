"use client";

import { useCallback, useMemo, useState } from "react";
import { EntitySelect } from "@/components/EntitySelect";
import { apiSend } from "@/lib/api/client";
import {
  dbFieldDisplayValue,
  dbFieldFallbackId,
  dbFieldsForTable,
  type RecordFieldDef,
} from "@/lib/entityDbFields";
import type { EntityRecord } from "@/lib/cbmainOps";

type FieldState = {
  value: string;
  dirty: boolean;
};

type FieldResult = {
  field: string;
  applied: boolean;
  reason?: string | null;
  error?: string;
};

type PatchResponse = {
  ok: boolean;
  results: FieldResult[];
};

function initFieldState(
  defs: RecordFieldDef[],
  record: Record<string, unknown>,
): Record<string, FieldState> {
  const out: Record<string, FieldState> = {};
  for (const def of defs) {
    out[def.key] = { value: dbFieldDisplayValue(def, record), dirty: false };
  }
  return out;
}

function buildFieldsPayload(
  defs: RecordFieldDef[],
  state: Record<string, FieldState>,
  record: Record<string, unknown>,
): Record<string, unknown> | null {
  const fields: Record<string, unknown> = {};
  for (const def of defs) {
    const s = state[def.key];
    if (!s?.dirty) continue;

    const trimmed = s.value.trim();
    const original = dbFieldDisplayValue(def, record);
    if (trimmed === original) continue;

    // Emptying a field that had a value means "clear it" (null in DB).
    if (trimmed === "") {
      fields[def.key] = null;
      continue;
    }

    if (def.kind === "number") {
      const n = Number(trimmed);
      if (Number.isNaN(n)) continue;
      fields[def.key] = n;
      continue;
    }

    if (def.kind === "checkbox") {
      fields[def.key] = trimmed === "true";
      continue;
    }

    if (def.kind === "json") {
      try {
        fields[def.key] = JSON.parse(trimmed);
      } catch {
        // Leave invalid JSON out of the payload — submit will no-op this field
        // rather than send a string into a jsonb column.
        continue;
      }
      continue;
    }

    if (def.kind === "fk_slug") {
      fields[def.key] = { slug: trimmed };
      continue;
    }

    fields[def.key] = trimmed;
  }
  return Object.keys(fields).length > 0 ? fields : null;
}

/**
 * DB-direct edit form (W3-A Cockpit CRUD) — writes straight to cb-main via
 * PATCH /cockpit/api/entities/:table/:id (apply_field_write per field, session
 * JWT). Replaces the wiki-first `EntityEditForm` as the drawer's Edit target
 * for ALL rows — that form + its `record-update` edge-fn client were removed
 * from the Cockpit tree in the DB-SoT cutover (see
 * `(internal design doc)` §C7); the
 * prod `record-update` edge function itself is a separate follow-up deletion.
 *
 * Every `fk_slug` field renders as a shared `EntitySelect` rather than a text
 * box (2026-08-10, task 234e3c5f — the operator, 2026-07-31: *"never hand-type an id
 * again"*). The wire format is unchanged: the picker's committed value is still
 * the slug, still submitted as `{ slug }`. What changed is that the operator
 * picks a real row instead of recalling a key — which is also the only way the
 * field can be *completed*, since a slug you don't know is a field you leave
 * empty.
 */
export function EntityDbEditForm({
  entity,
  onSaved,
}: {
  entity: EntityRecord;
  onSaved: () => void;
}) {
  const defs = useMemo(() => dbFieldsForTable(entity.record_table), [entity.record_table]);
  const [state, setState] = useState<Record<string, FieldState>>(() =>
    initFieldState(defs, entity.record),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<FieldResult[] | null>(null);

  const setField = useCallback((key: string, patch: Partial<FieldState>) => {
    setState((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));
    setResults(null);
    setError(null);
  }, []);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResults(null);

    const fields = buildFieldsPayload(defs, state, entity.record);
    if (!fields) {
      setError("No changes to save.");
      return;
    }

    setBusy(true);
    try {
      const res = await apiSend<PatchResponse>(
        `/cockpit/api/entities/${entity.record_table}/${entity.record_id}`,
        "PATCH",
        { fields },
      );
      setResults(res.results || []);
      const anyApplied = (res.results || []).some((r) => r.applied);
      if (anyApplied) onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (defs.length === 0) {
    return (
      <p className="task-desc">
        No DB-direct fields registered for <code>{entity.record_table}</code> yet.
      </p>
    );
  }

  return (
    <form className="drawer-edit" onSubmit={(e) => void onSubmit(e)}>
      <p className="task-desc" style={{ marginBottom: "0.75rem" }}>
        Writes straight to cb-main (session JWT, RLS-checked) — provenance src{" "}
        <code>human</code>. Only changed fields save; empty out a field to clear it.
      </p>

      {error ? <div className="error">{error}</div> : null}

      {results ? (
        <ul className="task-desc" style={{ marginBottom: "0.75rem", paddingLeft: "1.1rem" }}>
          {results.map((r) => (
            <li key={r.field}>
              <code>{r.field}</code>:{" "}
              {r.applied
                ? "saved"
                : r.error
                  ? `not saved — ${r.error}`
                  : `skipped (${r.reason || "no-op"})`}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="drawer-edit-fields">
        {defs.map((def) => (
          <FieldRow
            key={def.key}
            def={def}
            field={state[def.key]}
            record={entity.record}
            disabled={busy}
            onChange={setField}
          />
        ))}
      </div>

      <div
        className="drawer-edit-actions"
        style={{ display: "flex", gap: "0.5rem", marginTop: "1rem", flexWrap: "wrap" }}
      >
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}

function FieldRow({
  def,
  field,
  record,
  disabled,
  onChange,
}: {
  def: RecordFieldDef;
  field: FieldState | undefined;
  record: Record<string, unknown>;
  disabled: boolean;
  onChange: (key: string, patch: Partial<FieldState>) => void;
}) {
  const s = field ?? { value: "", dirty: false };
  const id = `entity-db-field-${def.key}`;

  // An entity reference is picked, never typed. `EntitySelect` brings its own
  // label element, so this branch returns before the shared <label> wrapper.
  if (def.kind === "fk_slug" && def.fkTable) {
    return (
      <div className="form-field" style={{ marginBottom: "0.65rem" }}>
        <EntitySelect
          label={def.label}
          table={def.fkTable}
          valueKey="slug"
          value={s.value}
          // Display-only: the committed value stays the slug, so a reference the
          // operator never touches stays undirty and writes nothing.
          resolveId={s.dirty ? null : dbFieldFallbackId(def, record)}
          disabled={disabled}
          inputId={id}
          onChange={(v) => onChange(def.key, { value: v, dirty: true })}
          hint={def.help}
        />
      </div>
    );
  }

  if (def.kind === "checkbox") {
    return (
      <div className="form-field" style={{ marginBottom: "0.65rem" }}>
        <label
          htmlFor={id}
          className="mirror-toggle"
          style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem" }}
        >
          <input
            id={id}
            type="checkbox"
            checked={s.value === "true"}
            disabled={disabled}
            onChange={(e) =>
              onChange(def.key, {
                value: e.target.checked ? "true" : "false",
                dirty: true,
              })
            }
          />
          {def.label}
        </label>
        {def.help ? (
          <p className="task-desc" style={{ margin: "0.25rem 0 0", fontSize: "0.75rem" }}>
            {def.help}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="form-field" style={{ marginBottom: "0.65rem" }}>
      <label htmlFor={id}>{def.label}</label>
      {def.kind === "textarea" || def.kind === "json" ? (
        <textarea
          id={id}
          rows={def.kind === "json" ? 8 : 3}
          value={s.value}
          placeholder={def.placeholder ?? (def.kind === "json" ? "{ }" : undefined)}
          disabled={disabled}
          spellCheck={def.kind === "json" ? false : undefined}
          style={
            def.kind === "json"
              ? { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "0.8rem" }
              : undefined
          }
          onChange={(e) => onChange(def.key, { value: e.target.value, dirty: true })}
        />
      ) : def.kind === "select" && def.options ? (
        <select
          id={id}
          value={s.value}
          disabled={disabled}
          onChange={(e) => onChange(def.key, { value: e.target.value, dirty: true })}
        >
          <option value="">—</option>
          {def.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          type={def.kind === "number" ? "number" : def.kind === "date" ? "date" : "text"}
          value={s.value}
          placeholder={def.placeholder}
          disabled={disabled}
          onChange={(e) => onChange(def.key, { value: e.target.value, dirty: true })}
        />
      )}
      {def.help ? (
        <p className="task-desc" style={{ margin: "0.25rem 0 0", fontSize: "0.75rem" }}>
          {def.help}
        </p>
      ) : null}
    </div>
  );
}
