"use client";

// Settings > Email rules (T#######): the sender/domain rules Cockpit sorts mail with, and the
// test-mode report. Read/write goes through /cockpit/api/email-rules (admin only, RLS behind it).

import { useCallback, useEffect, useState } from "react";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend, ApiRequestError } from "@/lib/api/client";

type EmailRule = {
  id: string;
  slug: string;
  match_kind: "sender_email" | "sender_domain" | "sender_localpart" | "subject_contains";
  pattern: string;
  outcome: "reply" | "task" | "fyi" | "nothing" | "skip" | "classify";
  priority: number;
  enabled: boolean;
  notes: string | null;
  updated_at: string;
  updated_by: string | null;
};

type ReportRow = {
  decision_id: string;
  sorted_at: string;
  gmail_thread_id: string;
  stage: string;
  skip_reason: string | null;
  rule_slug: string | null;
  outcome: string | null;
  confidence: number | null;
  would_action: string | null;
  would_task_title: string | null;
  desk_name: string | null;
  route_rule: string | null;
  cap_state: string | null;
  error: string | null;
  bot_trace: "no_cockpit_trace" | "acted" | "no_action";
  agree: boolean | null;
};

const RULE_COLUMNS = [
  { key: "slug", label: "Name" },
  { key: "matches", label: "Matches" },
  { key: "outcome", label: "Then" },
  { key: "priority", label: "Order" },
  { key: "enabled", label: "On" },
  { key: "notes", label: "Notes" },
  { key: "actions", label: "" },
];

const REPORT_COLUMNS = [
  { key: "when", label: "When" },
  { key: "stage", label: "Stage" },
  { key: "label", label: "Label" },
  { key: "confidence", label: "Confidence" },
  { key: "would_do", label: "Would do" },
  { key: "task_title", label: "Task title" },
  { key: "desk", label: "Desk" },
  { key: "limit", label: "Limit" },
  { key: "bot", label: "Emails bot" },
  { key: "agree", label: "Agree" },
];

const MATCH_KINDS = [
  { value: "sender_email", label: "Sender address" },
  { value: "sender_domain", label: "Sender domain" },
  { value: "sender_localpart", label: "Sender name before @" },
  { value: "subject_contains", label: "Subject contains" },
] as const;

const OUTCOMES = [
  { value: "reply", label: "Needs a reply" },
  { value: "task", label: "Needs a task" },
  { value: "fyi", label: "FYI" },
  { value: "nothing", label: "Nothing to do" },
  { value: "skip", label: "Skip (never ask the model)" },
  { value: "classify", label: "Watched: let the model decide" },
] as const;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;

function matchText(kind: string, pattern: string): string {
  switch (kind) {
    case "sender_email":
      return `From ${pattern}`;
    case "sender_domain":
      return `Anyone at ${pattern}`;
    case "sender_localpart":
      return `Sender name before @ is ${pattern}`;
    case "subject_contains":
      return `Subject contains "${pattern}"`;
    default:
      return pattern;
  }
}

function outcomeLabel(o: string): string {
  const found = OUTCOMES.find((x) => x.value === o);
  return found ? found.label : o;
}

function wouldActionLabel(a: string | null): string {
  switch (a) {
    case "none":
      return "Nothing";
    case "would_create_task":
      return "Create task";
    case "would_ask_joe":
      return "Ask the operator";
    case "would_fyi":
      return "FYI";
    default:
      return "—";
  }
}

function capStateLabel(s: string | null): string {
  switch (s) {
    case "ok":
      return "OK";
    case "dup_open_task":
      return "Already has an open task";
    case "capped_hourly":
      return "Over the hourly cap";
    default:
      return "—";
  }
}

function botTraceLabel(t: string): string {
  switch (t) {
    case "acted":
      return "Acted";
    case "no_action":
      return "Did nothing";
    case "no_cockpit_trace":
      return "No trace";
    default:
      return t;
  }
}

export function EmailRulesSettings() {
  const [tab, setTab] = useState<"rules" | "report">("rules");
  const [rules, setRules] = useState<EmailRule[]>([]);
  const [rulesLoading, setRulesLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adminRequired, setAdminRequired] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [formSlug, setFormSlug] = useState("");
  const [formMatchKind, setFormMatchKind] = useState("sender_email");
  const [formPattern, setFormPattern] = useState("");
  const [formOutcome, setFormOutcome] = useState("reply");
  const [formPriority, setFormPriority] = useState("100");
  const [formNotes, setFormNotes] = useState("");

  const [editId, setEditId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<{
    match_kind: string;
    pattern: string;
    outcome: string;
    priority: string;
    notes: string;
  } | null>(null);

  const [reportItems, setReportItems] = useState<ReportRow[]>([]);
  const [reportCounts, setReportCounts] = useState<Record<string, number>>({});
  const [reportLoading, setReportLoading] = useState(false);
  const [reportDays, setReportDays] = useState(7);
  const [lastReportDays, setLastReportDays] = useState<number | null>(null);

  function fail(e: unknown) {
    setAdminRequired(e instanceof ApiRequestError && e.status === 403);
    setError(e instanceof Error ? e.message : String(e));
  }

  const loadRules = useCallback(async () => {
    try {
      const res = await apiGet<{ items: EmailRule[] }>("/cockpit/api/email-rules");
      setRules(res.items);
    } catch (e) {
      fail(e);
    } finally {
      setRulesLoading(false);
    }
  }, []);

  async function loadReport(days: number) {
    setReportLoading(true);
    setError(null);
    setAdminRequired(false);
    try {
      const res = await apiGet<{ items: ReportRow[]; counts: Record<string, number> }>(
        `/cockpit/api/email-rules/report?days=${days}`,
      );
      setReportItems(res.items);
      setReportCounts(res.counts);
    } catch (e) {
      fail(e);
    } finally {
      setReportLoading(false);
    }
  }

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  // The report loads when its tab is first opened and when the period changes.
  function openReport() {
    setTab("report");
    if (lastReportDays !== reportDays) {
      setLastReportDays(reportDays);
      void loadReport(reportDays);
    }
  }

  function changeReportDays(days: number) {
    setReportDays(days);
    setLastReportDays(days);
    void loadReport(days);
  }

  function resetForm() {
    setFormSlug("");
    setFormMatchKind("sender_email");
    setFormPattern("");
    setFormOutcome("reply");
    setFormPriority("100");
    setFormNotes("");
  }

  function startEdit(rule: EmailRule) {
    setEditId(rule.id);
    setEditForm({
      match_kind: rule.match_kind,
      pattern: rule.pattern,
      outcome: rule.outcome,
      priority: String(rule.priority),
      notes: rule.notes || "",
    });
    setOk(null);
    setError(null);
  }

  function cancelEdit() {
    setEditId(null);
    setEditForm(null);
  }

  async function onAddRule() {
    const s = formSlug.trim();
    if (!SLUG_RE.test(s)) {
      setError("Name must start with a letter or digit; letters, digits, or -, 2–50 chars.");
      return;
    }
    const p = formPattern.trim();
    if (p.length < 2 || p.length > 200) {
      setError("Pattern must be 2–200 characters.");
      return;
    }
    setBusy(true);
    setError(null);
    setAdminRequired(false);
    setOk(null);
    try {
      await apiSend("/cockpit/api/email-rules", "POST", {
        slug: s,
        match_kind: formMatchKind,
        pattern: p,
        outcome: formOutcome,
        priority: Number.parseInt(formPriority, 10) || 100,
        notes: formNotes.trim() || null,
      });
      setOk("Rule added");
      resetForm();
      await loadRules();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function onSaveEdit() {
    if (!editId || !editForm) return;
    const p = editForm.pattern.trim();
    if (p.length < 2 || p.length > 200) {
      setError("Pattern must be 2–200 characters.");
      return;
    }
    setBusy(true);
    setError(null);
    setAdminRequired(false);
    setOk(null);
    try {
      await apiSend(
        `/cockpit/api/email-rules/${encodeURIComponent(editId)}`,
        "PATCH",
        {
          match_kind: editForm.match_kind,
          pattern: p,
          outcome: editForm.outcome,
          priority: Number.parseInt(editForm.priority, 10) || 100,
          notes: editForm.notes.trim() || null,
        },
      );
      setOk("Rule updated");
      setEditId(null);
      setEditForm(null);
      await loadRules();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(rule: EmailRule) {
    if (!window.confirm(`Delete rule ${rule.slug}?`)) return;
    setBusy(true);
    setError(null);
    setAdminRequired(false);
    setOk(null);
    try {
      await apiSend(
        `/cockpit/api/email-rules/${encodeURIComponent(rule.id)}`,
        "DELETE",
      );
      setOk("Rule deleted");
      await loadRules();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled(rule: EmailRule, enabled: boolean) {
    setBusy(true);
    setError(null);
    setAdminRequired(false);
    setOk(null);
    try {
      await apiSend(
        `/cockpit/api/email-rules/${encodeURIComponent(rule.id)}`,
        "PATCH",
        { enabled },
      );
      setOk(enabled ? `${rule.slug} enabled` : `${rule.slug} disabled`);
      await loadRules();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const sortedRules = [...rules].sort(
    (a, b) => a.priority - b.priority || a.slug.localeCompare(b.slug),
  );

  function ruleRows() {
    return sortedRules.map((rule) => {
      const isEditing = editId === rule.id;
      return (
        <tr key={rule.id}>
          <td>
            <NameButton onOpen={() => startEdit(rule)}>{rule.slug}</NameButton>
          </td>
          <td>
            {isEditing && editForm ? (
              <div className="settings-row">
                <select
                  value={editForm.match_kind}
                  onChange={(e) => setEditForm({ ...editForm, match_kind: e.target.value })}
                >
                  {MATCH_KINDS.map((m) => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
                <input
                  value={editForm.pattern}
                  onChange={(e) => setEditForm({ ...editForm, pattern: e.target.value })}
                />
              </div>
            ) : (
              matchText(rule.match_kind, rule.pattern)
            )}
          </td>
          <td>
            {isEditing && editForm ? (
              <select
                value={editForm.outcome}
                onChange={(e) => setEditForm({ ...editForm, outcome: e.target.value })}
              >
                {OUTCOMES.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            ) : (
              outcomeLabel(rule.outcome)
            )}
          </td>
          <td>
            {isEditing && editForm ? (
              <input
                type="number"
                value={editForm.priority}
                onChange={(e) => setEditForm({ ...editForm, priority: e.target.value })}
              />
            ) : (
              rule.priority
            )}
          </td>
          <td>
            <input
              type="checkbox"
              aria-label={`Enable ${rule.slug}`}
              checked={rule.enabled}
              disabled={busy}
              onChange={(e) => void toggleEnabled(rule, e.target.checked)}
            />
          </td>
          <td>
            {isEditing && editForm ? (
              <input
                value={editForm.notes}
                onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
              />
            ) : (
              rule.notes || "—"
            )}
          </td>
          <td className="td-actions">
            {isEditing ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void onSaveEdit()}
                >
                  Save
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={cancelEdit}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                <RowActions primaryLabel="Edit" onPrimary={() => startEdit(rule)} />
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void onDelete(rule)}
                >
                  Delete
                </button>
              </>
            )}
          </td>
        </tr>
      );
    });
  }

  function reportRows() {
    return reportItems.map((r) => (
      <tr key={r.decision_id}>
        <td>{new Date(r.sorted_at).toLocaleString()}</td>
        <td>
          {r.stage}
          {r.skip_reason ? ` (${r.skip_reason})` : ""}
          {r.rule_slug ? ` · ${r.rule_slug}` : ""}
        </td>
        <td>{r.outcome || "—"}</td>
        <td>{r.confidence == null ? "—" : `${Math.round(r.confidence * 100)}%`}</td>
        <td>{wouldActionLabel(r.would_action)}</td>
        <td>{r.would_task_title || "—"}</td>
        <td>{r.desk_name || "—"}</td>
        <td>{capStateLabel(r.cap_state)}</td>
        <td>{botTraceLabel(r.bot_trace)}</td>
        <td>{r.agree === null ? "—" : r.agree ? "Yes" : "No"}</td>
      </tr>
    ));
  }

  const shownError = error;

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Email rules</h1>
          <p>
            Cockpit sorts owner@example.com mail with these rules before any model is asked. Test mode: it records what it would do and does nothing else.
          </p>
        </div>
      </div>

      <div className="settings-row">
        <button
          type="button"
          className={tab === "rules" ? "btn btn-primary" : "btn"}
          onClick={() => setTab("rules")}
        >
          Rules
        </button>
        <button
          type="button"
          className={tab === "report" ? "btn btn-primary" : "btn"}
          onClick={openReport}
        >
          Test-mode report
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

      {tab === "rules" ? (
        <>
          <section className="settings-card">
            <h2>Add rule</h2>
            <div className="settings-grid">
              <div className="form-field">
                <label htmlFor="er-slug">Name</label>
                <input
                  id="er-slug"
                  value={formSlug}
                  onChange={(e) => setFormSlug(e.target.value)}
                  placeholder="e.g. acme-invoices"
                />
              </div>
              <div className="form-field">
                <label htmlFor="er-match">Match</label>
                <select
                  id="er-match"
                  value={formMatchKind}
                  onChange={(e) => setFormMatchKind(e.target.value)}
                >
                  {MATCH_KINDS.map((m) => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="er-pattern">Pattern</label>
                <input
                  id="er-pattern"
                  value={formPattern}
                  onChange={(e) => setFormPattern(e.target.value)}
                  placeholder="e.g. acme.com"
                />
              </div>
              <div className="form-field">
                <label htmlFor="er-outcome">Then</label>
                <select
                  id="er-outcome"
                  value={formOutcome}
                  onChange={(e) => setFormOutcome(e.target.value)}
                >
                  {OUTCOMES.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="er-priority">Order</label>
                <input
                  id="er-priority"
                  type="number"
                  value={formPriority}
                  onChange={(e) => setFormPriority(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="er-notes">Notes</label>
                <input
                  id="er-notes"
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                />
              </div>
            </div>
            <div className="settings-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void onAddRule()}
              >
                Add rule
              </button>
            </div>
          </section>

          <section className="settings-card">
            <h2>Rules</h2>
            <DataTable
              columns={RULE_COLUMNS}
              empty={rulesLoading ? "Loading…" : "No rules yet."}
            >
              {sortedRules.length === 0 ? undefined : ruleRows()}
            </DataTable>
          </section>
        </>
      ) : null}

      {tab === "report" ? (
        <section className="settings-card">
          <div className="settings-row">
            <select
              value={reportDays}
              onChange={(e) => changeReportDays(Number(e.target.value))}
            >
              <option value={7}>Last 7 days</option>
              <option value={14}>Last 14 days</option>
            </select>
          </div>
          <p>
            What Cockpit would have done, next to what it can see the Emails bot did. Most bot hand-offs are invisible to Cockpit, so &quot;No trace&quot; is not a disagreement.
          </p>
          {Object.keys(reportCounts).length > 0 ? (
            <p>
              {Object.entries(reportCounts).map(([k, v]) => `${k}: ${v}`).join(" · ")}
            </p>
          ) : null}
          <DataTable
            columns={REPORT_COLUMNS}
            empty={reportLoading ? "Loading…" : "Nothing sorted in this period."}
          >
            {reportItems.length === 0 ? undefined : reportRows()}
          </DataTable>
        </section>
      ) : null}
    </>
  );
}
