"use client";

import { gooseApiPath } from "@/lib/goose/client";
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import { useDomains } from "@/components/DomainsProvider";

// Settings → Goose, member allowed-domains editor (T#######, D-the operator-1; design
// §4.1 `goose_settings_user.allowed_domains`, §5.3
// `goose/settings/members/[userId]/domains`). Admin-only: the PUT route runs
// requireAdmin(). null = no extra restriction; a list walls that member's
// Goose retrieval to those domains.
//
// §5.3 has no route that returns members' CURRENT allowed_domains, so a row
// whose value the caller did not pass in `members` (and that was not saved in
// this session) is marked "Current setting not loaded" rather than guessed.

type Member = {
  user_id: string;
  email: string | null;
  role: string;
  deactivated_at: string | null;
};

type Edit = { restricted: boolean; codes: string[] };
type Draft = Edit & { known: boolean };

async function putDomains(
  userId: string,
  allowed: string[] | null,
): Promise<void> {
  const res = await fetch(
    gooseApiPath(`settings/members/${encodeURIComponent(userId)}/domains`),
    {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allowed_domains: allowed }),
    },
  );
  const json = (await res.json().catch(() => null)) as
    | { ok?: boolean; error?: string }
    | null;
  if (!res.ok || json?.ok === false) {
    throw new Error(json?.error || `Save failed (${res.status})`);
  }
}

export function GooseMemberDomains({
  members,
}: {
  members?: Record<string, string[] | null>;
}) {
  const { active, domainLabel } = useDomains();
  const [memberList, setMemberList] = useState<Member[]>([]);
  // Rows the admin has touched and not yet saved. Everything else is derived.
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  // Values written in this session: authoritative over `members` from props.
  const [saved, setSaved] = useState<Record<string, string[] | null>>({});
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiGet<{ members: Member[] }>("/cockpit/api/users");
        if (cancelled) return;
        setMemberList((res.members ?? []).filter((m) => m.deactivated_at == null));
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function isKnown(userId: string): boolean {
    return userId in saved || (members !== undefined && userId in members);
  }

  // A touched row shows the admin's edit; otherwise the value saved in this
  // session, else the one passed in, else unknown.
  function draftFor(userId: string): Draft {
    const edit = edits[userId];
    if (edit) return { ...edit, known: isKnown(userId) };
    if (!isKnown(userId)) return { restricted: false, codes: [], known: false };
    const val = userId in saved ? saved[userId] : (members?.[userId] ?? null);
    return { restricted: val !== null, codes: val ?? [], known: true };
  }

  function updateMode(userId: string, restricted: boolean) {
    const d = draftFor(userId);
    setEdits((prev) => ({ ...prev, [userId]: { restricted, codes: d.codes } }));
  }

  function toggleCode(userId: string, code: string) {
    const d = draftFor(userId);
    const codes = d.codes.includes(code)
      ? d.codes.filter((c) => c !== code)
      : [...d.codes, code];
    setEdits((prev) => ({
      ...prev,
      [userId]: { restricted: d.restricted, codes },
    }));
  }

  async function saveMember(userId: string) {
    const draft = draftFor(userId);

    const member = memberList.find((m) => m.user_id === userId);
    const email = member?.email ?? userId;

    if (draft.restricted && draft.codes.length === 0) {
      const confirmed = window.confirm(
        "This member's Goose will not be able to read any domain. Continue?",
      );
      if (!confirmed) return;
    }

    setSavingId(userId);
    setError(null);
    setOk(null);
    try {
      const allowed = draft.restricted ? draft.codes : null;
      await putDomains(userId, allowed);
      setSaved((prev) => ({ ...prev, [userId]: allowed }));
      setEdits((prev) => {
        const next = { ...prev };
        delete next[userId];
        return next;
      });
      setOk(`Saved ${email}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingId(null);
    }
  }

  return (
    <>
      <section className="settings-card">
          <h2>Member domains</h2>
          <p className="settings-hint">
            Limit which domains a member&apos;s Goose can read. No restriction
            means Goose follows the member&apos;s normal access.
          </p>
          {error ? <div className="error">{error}</div> : null}
          {ok ? <div className="flash-ok">{ok}</div> : null}
          {busy && memberList.length === 0 ? (
            <p className="muted">Loading…</p>
          ) : null}
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Access</th>
                  <th>Domains</th>
                  <th aria-label="Actions"></th>
                </tr>
              </thead>
              <tbody>
                {memberList.map((m) => {
                  const d = draftFor(m.user_id);
                  const isDirty = m.user_id in edits;
                  return (
                    <tr key={m.user_id}>
                      <td>
                        {m.email ?? m.user_id}
                        <div className="muted">{m.role}</div>
                      </td>
                      <td>
                        <select
                          id={`goose-dom-mode-${m.user_id}`}
                          value={d.restricted ? "restricted" : "all"}
                          onChange={(e) =>
                            updateMode(
                              m.user_id,
                              e.target.value === "restricted",
                            )
                          }
                        >
                          <option value="all">No restriction</option>
                          <option value="restricted">Only these domains</option>
                        </select>
                        {!d.known && !isDirty ? (
                          <div className="muted">Current setting not loaded</div>
                        ) : null}
                      </td>
                      <td>
                        {d.restricted ? (
                          active.map((dom) => (
                            <label key={dom.code} style={{ display: "inline-block", marginRight: "0.8rem" }}>
                              <input
                                type="checkbox"
                                checked={d.codes.includes(dom.code)}
                                onChange={() => toggleCode(m.user_id, dom.code)}
                              />{" "}
                              {domainLabel(dom.code)}
                            </label>
                          ))
                        ) : (
                          <span className="muted">All</span>
                        )}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn"
                          disabled={!isDirty || savingId === m.user_id}
                          onClick={() => void saveMember(m.user_id)}
                        >
                          {savingId === m.user_id ? "Saving…" : "Save"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
      </section>
    </>
  );
}
