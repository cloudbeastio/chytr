"use client";

import { useState } from "react";
import { useDomains } from "@/components/DomainsProvider";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiSend, ApiRequestError } from "@/lib/api/client";
import {
  DOMAIN_CODE_RE,
  DOMAIN_COLOR_RE,
  RESERVED_DOMAIN_CODES,
  type DomainRow,
} from "@/lib/domains";

const COLUMNS = [
  { key: "name", label: "Name" },
  { key: "code", label: "Code" },
  { key: "chip", label: "Chip" },
  { key: "color", label: "Color" },
  { key: "sort", label: "Order" },
  { key: "archived", label: "Archived" },
  { key: "actions", label: "" },
];

const DEFAULT_COLOR = "#9a8fd4";

function DomainChip({ d }: { d: Pick<DomainRow, "code" | "initial" | "color"> }) {
  return (
    <span
      className="chip"
      style={{ color: d.color, borderColor: d.color }}
      title={d.code}
    >
      {d.initial || d.code}
    </span>
  );
}

export function DomainsSettings() {
  const { domains, refresh, loading, error: loadError } = useDomains();
  const [error, setError] = useState<string | null>(null);
  const [adminRequired, setAdminRequired] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [editCode, setEditCode] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  const [initial, setInitial] = useState("");
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [sortOrder, setSortOrder] = useState("100");

  function resetForm() {
    setEditCode(null);
    setCode("");
    setLabel("");
    setInitial("");
    setColor(DEFAULT_COLOR);
    setSortOrder("100");
  }

  function startEdit(d: DomainRow) {
    setEditCode(d.code);
    setCode(d.code);
    setLabel(d.label);
    setInitial(d.initial || "");
    setColor(DOMAIN_COLOR_RE.test(d.color) ? d.color : DEFAULT_COLOR);
    setSortOrder(String(d.sort_order));
    setOk(null);
    setError(null);
  }

  function fail(e: unknown) {
    setAdminRequired(e instanceof ApiRequestError && e.status === 403);
    setError(e instanceof Error ? e.message : String(e));
  }

  async function onSave() {
    const c = code.trim();
    if (!editCode) {
      if (!DOMAIN_CODE_RE.test(c)) {
        setError("Code must start with a letter; letters, digits, _ or -, max 16.");
        return;
      }
      if ((RESERVED_DOMAIN_CODES as readonly string[]).includes(c.toLowerCase())) {
        setError(`Code "${c}" is reserved.`);
        return;
      }
    }
    if (!label.trim()) {
      setError("Label required");
      return;
    }
    if (!DOMAIN_COLOR_RE.test(color.trim())) {
      setError("Color must be a #rrggbb hex value");
      return;
    }
    const sort = Number.parseInt(sortOrder, 10);
    setBusy(true);
    setError(null);
    setAdminRequired(false);
    setOk(null);
    try {
      const payload = {
        label: label.trim(),
        initial: initial.trim() || null,
        color: color.trim(),
        sort_order: Number.isFinite(sort) ? sort : 100,
      };
      if (editCode) {
        await apiSend(
          `/cockpit/api/domains/${encodeURIComponent(editCode)}`,
          "PATCH",
          payload,
        );
      } else {
        await apiSend("/cockpit/api/domains", "POST", { code: c, ...payload });
      }
      setOk(editCode ? "Domain updated" : "Domain created");
      resetForm();
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function setArchived(d: DomainRow, archived: boolean) {
    setBusy(true);
    setError(null);
    setAdminRequired(false);
    setOk(null);
    try {
      await apiSend(
        `/cockpit/api/domains/${encodeURIComponent(d.code)}`,
        "PATCH",
        { archived },
      );
      setOk(archived ? `${d.code} archived` : `${d.code} restored`);
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const active = domains.filter((d) => !d.archived);
  const archived = domains.filter((d) => d.archived);

  function rows(list: DomainRow[]) {
    return list.map((d) => (
      <tr key={d.code}>
        <td>
          <NameButton onOpen={() => startEdit(d)}>{d.label}</NameButton>
        </td>
        <td>
          <code>{d.code}</code>
          {d.is_system ? " · system" : ""}
        </td>
        <td>
          <DomainChip d={d} />
        </td>
        <td>
          <span
            aria-hidden
            style={{
              display: "inline-block",
              width: 10,
              height: 10,
              borderRadius: 2,
              background: d.color,
              marginRight: 6,
            }}
          />
          <code>{d.color}</code>
        </td>
        <td>{d.sort_order}</td>
        <td>
          <input
            type="checkbox"
            aria-label={`Archive ${d.code}`}
            checked={d.archived}
            disabled={busy || d.is_system}
            title={
              d.is_system
                ? "System domain — cannot be archived (it is the fallback wall)"
                : d.archived
                  ? "Uncheck to restore"
                  : "Check to archive (hidden from create/edit pickers; existing rows keep it)"
            }
            onChange={(e) => void setArchived(d, e.target.checked)}
          />
        </td>
        <td className="td-actions">
          <RowActions primaryLabel="Edit" onPrimary={() => startEdit(d)} />
        </td>
      </tr>
    ));
  }

  const shownError = error ?? loadError;

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Domains</h1>
          <p>
            The task / project / comment wall. Archived domains stay valid for
            existing rows and filters, but drop out of create/edit pickers.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void refresh()}
        >
          Refresh
        </button>
      </div>

      {shownError ? (
        <div className="error">
          {adminRequired ? (
            <>
              <strong>Owner/admin access required.</strong> {shownError}
            </>
          ) : (
            shownError
          )}
        </div>
      ) : null}
      {ok ? <div className="flash-ok">{ok}</div> : null}

      <section className="settings-card">
        <h2>{editCode ? `Edit ${editCode}` : "New domain"}</h2>
        <div className="settings-grid">
          <div className="form-field">
            <label htmlFor="dm-code">Code</label>
            <input
              id="dm-code"
              value={code}
              readOnly={Boolean(editCode)}
              disabled={Boolean(editCode)}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. Acme (immutable once created)"
            />
          </div>
          <div className="form-field">
            <label htmlFor="dm-label">Label</label>
            <input
              id="dm-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Acme Corp"
            />
          </div>
          <div className="form-field">
            <label htmlFor="dm-initial">Initial</label>
            <input
              id="dm-initial"
              value={initial}
              maxLength={4}
              onChange={(e) => setInitial(e.target.value)}
              placeholder="e.g. AC"
            />
          </div>
          <div className="form-field">
            <label htmlFor="dm-color">Color</label>
            <div className="settings-row">
              <input
                id="dm-color"
                type="color"
                value={DOMAIN_COLOR_RE.test(color) ? color : DEFAULT_COLOR}
                onChange={(e) => setColor(e.target.value)}
                aria-label="Pick color"
              />
              <input
                value={color}
                onChange={(e) => setColor(e.target.value)}
                placeholder="#rrggbb"
                aria-label="Color hex"
              />
            </div>
          </div>
          <div className="form-field">
            <label htmlFor="dm-sort">Sort order</label>
            <input
              id="dm-sort"
              type="number"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value)}
            />
          </div>
          <div className="form-field">
            <label>Preview</label>
            <DomainChip
              d={{
                code: code || "CODE",
                initial: initial || null,
                color: DOMAIN_COLOR_RE.test(color) ? color : DEFAULT_COLOR,
              }}
            />
          </div>
        </div>
        <div className="settings-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void onSave()}
          >
            {editCode ? "Save domain" : "Add domain"}
          </button>
          {editCode ? (
            <button type="button" className="btn" disabled={busy} onClick={resetForm}>
              Cancel edit
            </button>
          ) : null}
        </div>
      </section>

      <section className="settings-card">
        <h2>Active domains</h2>
        <DataTable columns={COLUMNS} empty={loading ? "Loading…" : "No active domains."}>
          {active.length === 0 ? undefined : rows(active)}
        </DataTable>
      </section>

      {archived.length > 0 ? (
        <section className="settings-card settings-card-muted">
          <h2>Archived</h2>
          <DataTable columns={COLUMNS} empty="No archived domains.">
            {rows(archived)}
          </DataTable>
        </section>
      ) : null}
    </>
  );
}
