"use client";

import { useEffect, useMemo, useState } from "react";
import { EntitySelect } from "@/components/EntitySelect";
import { Modal } from "@/components/Modal";
import { apiSend } from "@/lib/api/client";
import type { EntityTable } from "@/lib/cbmainOps";
import {
  dbFieldsForTable,
  requiredCreateFields,
  type RecordFieldDef,
} from "@/lib/entityDbFields";

type CreateResponse = {
  ok: boolean;
  created: boolean;
  table: EntityTable;
  id: string;
  slug: string;
};

/**
 * "+ New" modal (W3-A Cockpit CRUD) — POSTs to
 * /cockpit/api/entities/:table, which calls cb-main `entity_create` under the
 * caller's session JWT. Provenance src is always 'human'.
 *
 * Entity references are picked via the shared `EntitySelect`, not typed
 * (2026-08-10, task 234e3c5f). Create is where a typed slug hurts most: a
 * mistyped one fails the whole create with "no accounts row with slug X" after
 * the operator has filled in every other field, so the reference that is hardest
 * to remember is the one that discards the most work when it is wrong.
 */
export function EntityCreateModal({
  table,
  open,
  onClose,
  onCreated,
  defaults,
}: {
  table: EntityTable;
  open: boolean;
  onClose: () => void;
  onCreated: (result: CreateResponse) => void;
  /** Prefill create fields (e.g. account_id slug from the open account drawer). */
  defaults?: Record<string, string>;
}) {
  const defs = useMemo(() => dbFieldsForTable(table), [table]);
  const required = useMemo(() => new Set(requiredCreateFields(table)), [table]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      // campaigns.campaign_type is NOT NULL — seed a safe default so create
      // doesn't 500 if the operator leaves Type untouched.
      const seeded =
        table === "campaigns"
          ? { campaign_type: "outbound_marketing", ...(defaults || {}) }
          : defaults
            ? { ...defaults }
            : {};
      setValues(seeded);
      setError(null);
    }
  }, [open, table, defaults]);

  const missingRequired = [...required].filter((k) => !(values[k] || "").trim());
  const canSubmit = missingRequired.length === 0 && !busy;

  async function onSubmit() {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const fields: Record<string, unknown> = {};
      for (const def of defs) {
        const raw = (values[def.key] || "").trim();
        if (!raw) continue;
        if (def.kind === "number") {
          const n = Number(raw);
          if (!Number.isNaN(n)) fields[def.key] = n;
        } else if (def.kind === "checkbox") {
          fields[def.key] = raw === "true";
        } else if (def.kind === "fk_slug") {
          fields[def.key] = { slug: raw };
        } else {
          fields[def.key] = raw;
        }
      }
      const res = await apiSend<CreateResponse>(
        `/cockpit/api/entities/${table}`,
        "POST",
        { fields },
      );
      onCreated(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title={`New ${table.replace(/s$/, "")}`}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canSubmit}
            onClick={() => void onSubmit()}
          >
            {busy ? "Creating…" : "Create"}
          </button>
        </>
      }
    >
      {error ? <div className="error">{error}</div> : null}
      {defs.length === 0 ? (
        <p className="task-desc">No create fields registered for {table}.</p>
      ) : (
        defs.map((def) => (
          <CreateField
            key={def.key}
            def={def}
            required={required.has(def.key)}
            value={values[def.key] || ""}
            disabled={busy}
            onChange={(v) => setValues((prev) => ({ ...prev, [def.key]: v }))}
          />
        ))
      )}
    </Modal>
  );
}

function CreateField({
  def,
  required,
  value,
  disabled,
  onChange,
}: {
  def: RecordFieldDef;
  required: boolean;
  value: string;
  disabled: boolean;
  onChange: (v: string) => void;
}) {
  const id = `entity-create-${def.key}`;
  const label = required ? `${def.label} *` : def.label;

  // An entity reference is picked, never typed — `EntitySelect` brings its own
  // label, so this branch returns before the shared <label> wrapper.
  if (def.kind === "fk_slug" && def.fkTable) {
    return (
      <div className="form-field" style={{ marginBottom: "0.65rem" }}>
        <EntitySelect
          label={label}
          table={def.fkTable}
          valueKey="slug"
          value={value}
          disabled={disabled}
          inputId={id}
          onChange={onChange}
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
            checked={value === "true"}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? "true" : "false")}
          />
          {label}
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
      <label htmlFor={id}>{label}</label>
      {def.kind === "textarea" ? (
        <textarea
          id={id}
          rows={3}
          value={value}
          placeholder={def.placeholder}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : def.kind === "select" && def.options ? (
        <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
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
          value={value}
          placeholder={def.placeholder}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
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
