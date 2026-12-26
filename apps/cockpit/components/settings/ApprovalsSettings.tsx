"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiSend } from "@/lib/api/client";
import type { ApprovalEntityShape, ApprovalTypeContract } from "@/lib/approvalShapes";

function pretty(v: unknown): string {
  try {
    return JSON.stringify(v ?? null, null, 2);
  } catch {
    return String(v);
  }
}

function parseJson(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
}

export function ApprovalsSettings() {
  const [contracts, setContracts] = useState<ApprovalTypeContract[]>([]);
  const [shapes, setShapes] = useState<ApprovalEntityShape[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState<string>("");

  const [allowed, setAllowed] = useState("[]");
  const [required, setRequired] = useState("[]");
  const [enums, setEnums] = useState("{}");
  const [fks, setFks] = useState("{}");
  const [notes, setNotes] = useState("");
  const [active, setActive] = useState(true);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{
        contracts: ApprovalTypeContract[];
        shapes: ApprovalEntityShape[];
      }>("/cockpit/api/approval-shapes");
      setContracts(res.contracts || []);
      setShapes(res.shapes || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = useMemo(
    () => shapes.find((s) => `${s.item_type}:${s.entity_table}:${s.contract_version}` === sel) ?? null,
    [shapes, sel],
  );

  useEffect(() => {
    if (!selected) return;
    setAllowed(pretty(selected.allowed_fields));
    setRequired(pretty(selected.required_fields));
    setEnums(pretty(selected.enum_values));
    setFks(pretty(selected.fk_fields));
    setNotes(selected.notes || "");
    setActive(selected.active);
    setOk(null);
  }, [selected]);

  async function save() {
    if (!selected) return;
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const body = {
        item_type: selected.item_type,
        entity_table: selected.entity_table,
        contract_version: selected.contract_version,
        allowed_fields: parseJson(allowed, "allowed_fields"),
        required_fields: parseJson(required, "required_fields"),
        enum_values: parseJson(enums, "enum_values"),
        fk_fields: parseJson(fks, "fk_fields"),
        notes: notes.trim() || null,
        active,
      };
      await apiSend("/cockpit/api/approval-shapes", "PATCH", body);
      setOk("saved");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <h2>Approval types + entity shapes</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Card species live in <code>approval_type_contracts</code>. Entity field
        shapes (what a create may send) are editable here. No new item types —
        this is the allow/require list the operator approves against.
      </p>
      {error ? <div className="error">{error}</div> : null}
      {ok ? <p className="muted">{ok}</p> : null}

      <h3>Card species</h3>
      <table className="data">
        <thead>
          <tr>
            <th>type</th>
            <th>kind</th>
            <th>v</th>
            <th>active</th>
          </tr>
        </thead>
        <tbody>
          {contracts.map((c) => (
            <tr key={`${c.item_type}:${c.contract_version}`}>
              <td className="mono">{c.item_type}</td>
              <td>{c.on_approve_kind || "—"}</td>
              <td>{c.contract_version}</td>
              <td>{c.active ? "yes" : "no"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>Entity shapes</h3>
      <label>
        Shape
        <select
          value={sel}
          onChange={(e) => setSel(e.target.value)}
          style={{ display: "block", minWidth: "22rem", margin: "0.35rem 0 0.8rem" }}
        >
          <option value="">select…</option>
          {shapes.map((s) => {
            const k = `${s.item_type}:${s.entity_table}:${s.contract_version}`;
            return (
              <option key={k} value={k}>
                {s.item_type} / {s.entity_table} v{s.contract_version}
                {s.active ? "" : " (inactive)"}
              </option>
            );
          })}
        </select>
      </label>

      {selected ? (
        <div>
          <label>
            allowed_fields
            <textarea rows={8} value={allowed} onChange={(e) => setAllowed(e.target.value)} />
          </label>
          <label>
            required_fields
            <textarea rows={4} value={required} onChange={(e) => setRequired(e.target.value)} />
          </label>
          <label>
            enum_values
            <textarea rows={5} value={enums} onChange={(e) => setEnums(e.target.value)} />
          </label>
          <label>
            fk_fields (column → table)
            <textarea rows={4} value={fks} onChange={(e) => setFks(e.target.value)} />
          </label>
          <label>
            notes
            <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
          <label style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
            <input
              type="checkbox"
              checked={active}
              onChange={(e) => setActive(e.target.checked)}
            />
            active
          </label>
          <button type="button" className="btn btn-good" disabled={busy} onClick={() => void save()}>
            Save shape
          </button>
        </div>
      ) : null}
    </div>
  );
}
