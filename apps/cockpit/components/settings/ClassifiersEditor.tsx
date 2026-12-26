"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiRequestError, apiGet, apiSend } from "@/lib/api/client";
import type {
  ClassifierFlow,
  ClassifierFlowDetail,
  ClassifierFlowList,
  ClassifierQuestionSet,
} from "@/lib/classifiers";

type QType = "choice" | "score" | "bool";

type QRow = {
  key: string;
  type: QType;
  instructions: string;
  choicesText: string;
  min: string;
  max: string;
};

type FlowCard = { flow: ClassifierFlow; question_sets: ClassifierQuestionSet[] };

const EMPTY_ROW: QRow = {
  key: "",
  type: "choice",
  instructions: "",
  choicesText: "",
  min: "0",
  max: "1",
};

function rowsFromSet(set: ClassifierQuestionSet | null): QRow[] {
  if (!set) return [{ ...EMPTY_ROW }];
  const rows = Object.entries(set.questions ?? {}).map(([key, raw]) => {
    const spec = (raw ?? {}) as {
      type?: string;
      instructions?: string;
      choices?: string[];
      min?: number;
      max?: number;
    };
    const type: QType =
      spec.type === "score" ? "score" : spec.type === "noul" || spec.type === "bool" ? "bool" : "choice";
    return {
      key,
      type,
      instructions: spec.instructions ?? "",
      choicesText: Array.isArray(spec.choices) ? spec.choices.join("\n") : "",
      min: spec.min == null ? "0" : String(spec.min),
      max: spec.max == null ? "1" : String(spec.max),
    };
  });
  return rows.length ? rows : [{ ...EMPTY_ROW }];
}

function questionsFromRows(rows: QRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    const instructions = row.instructions.trim();
    if (row.type === "choice") {
      const choices = row.choicesText
        .split("\n")
        .map((c) => c.trim())
        .filter(Boolean);
      out[key] = {
        type: "choice",
        choices,
        ...(instructions ? { instructions } : {}),
      };
    } else if (row.type === "score") {
      out[key] = {
        type: "score",
        min: Number(row.min),
        max: Number(row.max),
        ...(instructions ? { instructions } : {}),
      };
    } else {
      out[key] = {
        type: "bool",
        ...(instructions ? { instructions } : {}),
      };
    }
  }
  return out;
}

function pinned(card: FlowCard): ClassifierQuestionSet | null {
  return (
    card.question_sets.find((s) => s.id === card.flow.question_set_id) ??
    card.question_sets[0] ??
    null
  );
}

function messageOf(e: unknown): string {
  if (e instanceof ApiRequestError && e.status === 403) {
    return "You don't have permission to change classifiers. An admin app session, or the classifiers:write permission, is required.";
  }
  return e instanceof Error ? e.message : String(e);
}

export function ClassifiersEditor() {
  const [cards, setCards] = useState<FlowCard[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<{ ok: true } & ClassifierFlowList>(
        `/cockpit/api/classifiers/flows${showArchived ? "?include_archived=true" : ""}`,
      );
      setCards(Array.isArray(res.flows) ? res.flows : []);
      setCanEdit(Boolean(res.can_edit));
    } catch (e) {
      setCards([]);
      setCanEdit(false);
      setError(messageOf(e));
    } finally {
      setLoading(false);
    }
  }, [showArchived]);

  useEffect(() => {
    void load();
  }, [load]);

  function applyDetail(detail: ClassifierFlowDetail) {
    setCanEdit(Boolean(detail.can_edit));
    setCards((prev) => {
      const next = prev.filter((c) => c.flow.flow_key !== detail.flow.flow_key);
      if (!(detail.flow.archived_at && !showArchived)) {
        next.push({ flow: detail.flow, question_sets: detail.question_sets });
      }
      next.sort((a, b) => a.flow.flow_key.localeCompare(b.flow.flow_key));
      return next;
    });
    setOpenKey(detail.flow.archived_at && !showArchived ? null : detail.flow.flow_key);
  }

  return (
    <section style={{ marginTop: "1.25rem" }}>
      <div className="subhead">
        Flows
        <label className="card-check" style={{ marginLeft: "1rem" }}>
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />
          <span>Show archived</span>
        </label>
        {canEdit ? (
          <button type="button" className="btn" onClick={() => setCreating((v) => !v)}>
            {creating ? "Close" : "New flow"}
          </button>
        ) : null}
      </div>
      <p className="muted">
        Question sets are content-hashed and immutable. Saving an edit writes the next
        version and pins it. Closed answers only: choice, score, or yes/no.
      </p>

      {error ? <div className="error">{error}</div> : null}
      {notice ? <p className="hint">{notice}</p> : null}

      {creating && canEdit ? (
        <CreateFlow
          onCancel={() => setCreating(false)}
          onCreated={(detail) => {
            applyDetail(detail);
            setCreating(false);
            setNotice(`Created ${detail.flow.flow_key}.`);
          }}
        />
      ) : null}

      {loading && cards.length === 0 ? <div className="empty">Loading flows…</div> : null}
      {!loading && !error && cards.length === 0 ? (
        <p className="empty">No classifier flows yet.</p>
      ) : null}

      {cards.map((card) => (
        <FlowEditor
          key={card.flow.flow_key}
          card={card}
          canEdit={canEdit}
          open={openKey === card.flow.flow_key}
          onToggle={() =>
            setOpenKey((k) => (k === card.flow.flow_key ? null : card.flow.flow_key))
          }
          onSaved={(detail, note) => {
            applyDetail(detail);
            setNotice(note);
          }}
          onError={setError}
        />
      ))}
    </section>
  );
}

function CreateFlow({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (detail: ClassifierFlowDetail) => void;
}) {
  const [flowKey, setFlowKey] = useState("");
  const [description, setDescription] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [rows, setRows] = useState<QRow[]>([{ ...EMPTY_ROW, key: "label" }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiSend<{ ok: true } & ClassifierFlowDetail>(
        "/cockpit/api/classifiers/flows",
        "POST",
        {
          flow_key: flowKey.trim(),
          description: description.trim(),
          enabled,
          questions: questionsFromRows(rows),
        },
      );
      onCreated(res);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-card" style={{ marginBottom: "1rem" }}>
      <h3>New flow</h3>
      {error ? <div className="error">{error}</div> : null}
      <div className="form-field">
        <label htmlFor="cf-key">Flow key</label>
        <input
          id="cf-key"
          value={flowKey}
          onChange={(e) => setFlowKey(e.target.value)}
          placeholder="activity.quality"
          autoComplete="off"
        />
      </div>
      <div className="form-field">
        <label htmlFor="cf-desc">Description</label>
        <input
          id="cf-desc"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <label className="card-check">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span>Enabled</span>
      </label>
      <QuestionRows idPrefix="new" rows={rows} onChange={setRows} />
      <p>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit()}>
          {busy ? "Saving…" : "Create flow"}
        </button>{" "}
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </p>
    </div>
  );
}

function FlowEditor({
  card,
  canEdit,
  open,
  onToggle,
  onSaved,
  onError,
}: {
  card: FlowCard;
  canEdit: boolean;
  open: boolean;
  onToggle: () => void;
  onSaved: (detail: ClassifierFlowDetail, note: string) => void;
  onError: (msg: string) => void;
}) {
  const current = pinned(card);
  const [description, setDescription] = useState(card.flow.description);
  const [enabled, setEnabled] = useState(card.flow.enabled);
  const [rows, setRows] = useState<QRow[]>(() => rowsFromSet(current));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDescription(card.flow.description);
    setEnabled(card.flow.enabled);
    setRows(rowsFromSet(pinned(card)));
  }, [card]);

  const base = `/cockpit/api/classifiers/flows/${encodeURIComponent(card.flow.flow_key)}`;

  async function saveMeta() {
    setBusy(true);
    onError("");
    try {
      const res = await apiSend<{ ok: true } & ClassifierFlowDetail>(base, "PATCH", {
        description: description.trim(),
        enabled,
      });
      onSaved(res, `Updated ${card.flow.flow_key}.`);
    } catch (e) {
      onError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveQuestions() {
    setBusy(true);
    onError("");
    try {
      const res = await apiSend<{ ok: true } & ClassifierFlowDetail>(
        `${base}/question-sets`,
        "POST",
        { questions: questionsFromRows(rows), pin: true },
      );
      onSaved(res, `Pinned a new question-set version on ${card.flow.flow_key}.`);
    } catch (e) {
      onError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  const archived = Boolean(card.flow.archived_at);

  async function setArchived(next: boolean) {
    const key = card.flow.flow_key;
    const ok = window.confirm(
      next
        ? `Archive ${key}? It stops running and is hidden from this list. Runs and question sets are kept, and you can restore it later.`
        : `Restore ${key}? It comes back disabled.`,
    );
    if (!ok) return;
    setBusy(true);
    onError("");
    try {
      const res = await apiSend<{ ok: true } & ClassifierFlowDetail>(
        `${base}/archive`,
        next ? "POST" : "DELETE",
      );
      onSaved(res, next ? `Archived ${key}.` : `Restored ${key} (disabled).`);
    } catch (e) {
      onError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function pin(id: string) {
    setBusy(true);
    onError("");
    try {
      const res = await apiSend<{ ok: true } & ClassifierFlowDetail>(
        `${base}/question-sets/${encodeURIComponent(id)}/pin`,
        "POST",
      );
      onSaved(res, `Pinned version on ${card.flow.flow_key}.`);
    } catch (e) {
      onError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-card" style={{ marginTop: "0.75rem" }}>
      <div className="panel-head">
        <div>
          <h3>
            <button type="button" className="linkish" onClick={onToggle}>
              {card.flow.flow_key}
            </button>{" "}
            <span className={card.flow.enabled ? "chip chip-ok" : "chip"}>{card.flow.enabled ? "enabled" : "disabled"}</span>
            {archived ? <span className="chip"> archived</span> : null}
          </h3>
          <p className="muted">{card.flow.description}</p>
        </div>
        {canEdit ? (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void setArchived(!archived)}
          >
            {archived ? "Restore" : "Archive"}
          </button>
        ) : null}
      </div>
      {!open ? null : (
        <>
          <p className="muted">
            Pinned version {current?.version ?? "—"} ·{" "}
            <a href={`/decisions/${encodeURIComponent(card.flow.flow_key)}`}>
              Thresholds and gate actions
            </a>
          </p>
          {canEdit && archived ? (
            <p className="hint">
              Archived{card.flow.archived_at ? ` ${card.flow.archived_at.slice(0, 10)}` : ""}.
              Restore it to edit; it comes back disabled.
            </p>
          ) : null}
          {canEdit && !archived ? (
            <>
              <div className="form-field">
                <label htmlFor={`d-${card.flow.flow_key}`}>Description</label>
                <input
                  id={`d-${card.flow.flow_key}`}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <label className="card-check">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                />
                <span>Enabled</span>
              </label>
              <p>
                <button type="button" className="btn" disabled={busy} onClick={() => void saveMeta()}>
                  Save flow
                </button>
              </p>
              <div className="subhead">Pinned question set</div>
              <QuestionRows idPrefix={card.flow.flow_key} rows={rows} onChange={setRows} />
              <p>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void saveQuestions()}
                >
                  {busy ? "Saving…" : "Save as new version and pin"}
                </button>
              </p>
            </>
          ) : (
            <QuestionPreview set={current} />
          )}
          {canEdit && !archived ? (
            <p>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void setArchived(true)}
              >
                Archive flow
              </button>
            </p>
          ) : null}
          <div className="subhead">Versions</div>
          <ul>
            {card.question_sets.map((set) => (
              <li key={set.id}>
                v{set.version}
                {set.id === card.flow.question_set_id ? " · pinned" : ""}
                {canEdit && set.id !== card.flow.question_set_id ? (
                  <>
                    {" "}
                    <button type="button" className="btn" disabled={busy} onClick={() => void pin(set.id)}>
                      Pin
                    </button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function QuestionPreview({ set }: { set: ClassifierQuestionSet | null }) {
  if (!set) return <p className="empty">No question set pinned.</p>;
  return (
    <ul>
      {Object.entries(set.questions ?? {}).map(([key, raw]) => {
        const spec = (raw ?? {}) as { type?: string; choices?: string[] };
        const label = spec.type === "noul" ? "bool" : spec.type ?? "unknown";
        const extra = spec.type === "choice" && spec.choices ? `: ${spec.choices.join(", ")}` : "";
        return (
          <li key={key}>
            <code className="mono">{key}</code> · {label}
            {extra}
          </li>
        );
      })}
    </ul>
  );
}

function QuestionRows({
  idPrefix,
  rows,
  onChange,
}: {
  idPrefix: string;
  rows: QRow[];
  onChange: (rows: QRow[]) => void;
}) {
  function patch(index: number, next: Partial<QRow>) {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...next } : row)));
  }
  const fid = (part: string, index: number) => `${idPrefix}-${part}-${index}`;
  return (
    <div>
      {rows.map((row, index) => (
        <div key={index} className="settings-card" style={{ marginTop: "0.5rem" }}>
          <div className="form-field">
            <label htmlFor={fid("qk", index)}>Question key</label>
            <input
              id={fid("qk", index)}
              value={row.key}
              onChange={(e) => patch(index, { key: e.target.value })}
              autoComplete="off"
            />
          </div>
          <div className="form-field">
            <label htmlFor={fid("qt", index)}>Answer space</label>
            <select
              id={fid("qt", index)}
              value={row.type}
              onChange={(e) => patch(index, { type: e.target.value as QType })}
            >
              <option value="choice">choice</option>
              <option value="score">score</option>
              <option value="bool">yes / no</option>
            </select>
          </div>
          <div className="form-field">
            <label htmlFor={fid("qi", index)}>Instructions</label>
            <input
              id={fid("qi", index)}
              value={row.instructions}
              onChange={(e) => patch(index, { instructions: e.target.value })}
            />
          </div>
          {row.type === "choice" ? (
            <div className="form-field">
              <label htmlFor={fid("qc", index)}>Choices (one per line)</label>
              <textarea
                id={fid("qc", index)}
                rows={4}
                value={row.choicesText}
                onChange={(e) => patch(index, { choicesText: e.target.value })}
              />
            </div>
          ) : null}
          {row.type === "score" ? (
            <div className="form-row">
              <div className="form-field">
                <label htmlFor={fid("qmin", index)}>Min</label>
                <input
                  id={fid("qmin", index)}
                  value={row.min}
                  onChange={(e) => patch(index, { min: e.target.value })}
                />
              </div>
              <div className="form-field">
                <label htmlFor={fid("qmax", index)}>Max</label>
                <input
                  id={fid("qmax", index)}
                  value={row.max}
                  onChange={(e) => patch(index, { max: e.target.value })}
                />
              </div>
            </div>
          ) : null}
          {rows.length > 1 ? (
            <button
              type="button"
              className="btn"
              onClick={() => onChange(rows.filter((_, i) => i !== index))}
            >
              Remove question
            </button>
          ) : null}
        </div>
      ))}
      <p>
        <button type="button" className="btn" onClick={() => onChange([...rows, { ...EMPTY_ROW }])}>
          Add question
        </button>
      </p>
    </div>
  );
}
