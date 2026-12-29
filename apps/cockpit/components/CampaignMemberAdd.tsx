"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/Modal";
import { apiGet, apiSend } from "@/lib/api/client";
import type { AddResult } from "@/lib/campaignMembersAdd";
import type { CampaignOption, ContactCandidate } from "@/lib/campaignMemberSearch";
import { relationshipLabel } from "@/lib/recordUpdateFields";

/**
 * Manual "add existing contacts to a campaign" (T#######). One component file,
 * two entry points that share the result list and the "Add anyway" flow:
 *
 *  - `CampaignAddContactsSection` — campaign drawer: search people by name,
 *    email or company, tick several, add in one go.
 *  - `AddToCampaignModal` — contact drawer + Contacts list row: search
 *    campaigns, pick one, add.
 *
 * Both POST to `/cockpit/api/campaign-members` with `contact_ids`. Adding sends
 * nothing; a relationship override is per person and only after the operator
 * sees the name and clicks "Add anyway".
 */

type AddResponse = {
  ok: true;
  campaign: { id: string; name: string | null };
  results: AddResult[];
  sending_list_note: string | null;
};

type Labeled = AddResult & { label: string };

const SEARCH_DEBOUNCE_MS = 250;

function useDebounced<T>(value: T, ms = SEARCH_DEBOUNCE_MS): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function statusChip(status: string): string {
  const s = status.toLowerCase();
  if (s === "disqualified") return "chip chip-crit";
  if (s === "targeted" || s === "contacted") return "chip chip-off";
  return "chip chip-ok";
}

async function postAdd(
  campaignId: string,
  contactIds: string[],
  overrideIds: string[] = [],
): Promise<AddResponse> {
  return apiSend<AddResponse>("/cockpit/api/campaign-members", "POST", {
    campaign_id: campaignId,
    contact_ids: contactIds,
    override_contact_ids: overrideIds,
  });
}

/** Per-person outcome list with the "Add anyway" control for relationship refusals. */
function AddResults({
  results,
  note,
  campaignId,
  onOverridden,
}: {
  results: Labeled[];
  note: string | null;
  campaignId: string;
  onOverridden: (r: AddResult, note: string | null) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function addAnyway(r: Labeled) {
    setBusy(r.contact_id);
    setErr(null);
    try {
      const res = await postAdd(campaignId, [r.contact_id], [r.contact_id]);
      const next = res.results[0];
      if (next) onOverridden(next, res.sending_list_note);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  if (results.length === 0) return null;
  return (
    <div className="cm-add-results" role="status" aria-live="polite">
      {err ? <div className="error">{err}</div> : null}
      <ul className="cm-add-result-list">
        {results.map((r) => (
          <li key={r.contact_id} className={`cm-add-result cm-add-${r.status}`}>
            <span className="cm-add-result-name">{r.label}</span>
            <span className="cm-add-result-msg">
              {r.status === "added" ? (
                <span className="chip chip-ok">added</span>
              ) : r.status === "already_member" ? (
                <span className={statusChip(r.member_status || "member")}>
                  {r.member_status || "member"}
                </span>
              ) : (
                <span className="chip chip-warn">not added</span>
              )}{" "}
              {r.message}
            </span>
            {r.status === "blocked_relationship" ? (
              <button
                type="button"
                className="btn"
                disabled={busy !== null}
                onClick={() => void addAnyway(r)}
                title={`Records an override for ${r.label} only`}
              >
                {busy === r.contact_id ? "Adding…" : `Add ${r.label} anyway`}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {note ? <p className="hint cm-add-note">{note}</p> : null}
    </div>
  );
}

function mergeResult(prev: Labeled[], next: AddResult): Labeled[] {
  return prev.map((r) =>
    r.contact_id === next.contact_id ? { ...next, label: r.label } : r,
  );
}

/* ------------------------------------------------------------------ *
 * Campaign → search people → add several
 * ------------------------------------------------------------------ */

export function AddContactsToCampaignModal({
  campaignId,
  campaignName,
  open,
  onClose,
  onAdded,
}: {
  campaignId: string;
  campaignName?: string | null;
  open: boolean;
  onClose: () => void;
  onAdded?: () => void;
}) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim());
  const [hits, setHits] = useState<ContactCandidate[]>([]);
  const [searchedQ, setSearchedQ] = useState<string | null>(null);
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [results, setResults] = useState<Labeled[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Fetch in the effect, set state only in the async callbacks. The modal is
  // mounted only while open, so its state resets on every open.
  useEffect(() => {
    if (!open || dq.length < 2) return;
    let cancelled = false;
    apiGet<{ contacts: ContactCandidate[] }>(
      `/cockpit/api/campaigns/${campaignId}/member-candidates?q=${encodeURIComponent(dq)}`,
    )
      .then((res) => {
        if (cancelled) return;
        setHits(res.contacts || []);
        setSearchedQ(dq);
      })
      .catch((e) => {
        if (cancelled) return;
        setErr(e instanceof Error ? e.message : String(e));
        setSearchedQ(dq);
      });
    return () => {
      cancelled = true;
    };
  }, [open, campaignId, dq]);
  const searching = dq.length >= 2 && searchedQ !== dq;

  function toggle(c: ContactCandidate) {
    setPicked((prev) => {
      const next = new Map(prev);
      if (next.has(c.id)) next.delete(c.id);
      else next.set(c.id, c.full_name || c.email || "Unnamed contact");
      return next;
    });
  }

  async function add() {
    if (picked.size === 0) return;
    setBusy(true);
    setErr(null);
    try {
      const ids = [...picked.keys()];
      const res = await postAdd(campaignId, ids);
      const labeled = res.results.map((r) => ({
        ...r,
        label: picked.get(r.contact_id) || r.contact_id,
      }));
      setResults(labeled);
      setNote(res.sending_list_note);
      // Mark people now on the campaign so they can't be ticked again.
      const statusById = new Map(
        res.results
          .filter((r) => r.status === "added" || r.status === "already_member")
          .map((r) => [r.contact_id, r.member_status || "targeted"]),
      );
      setHits((prev) =>
        prev.map((h) =>
          statusById.has(h.id) ? { ...h, member_status: statusById.get(h.id) ?? null } : h,
        ),
      );
      setPicked(new Map());
      if (res.results.some((r) => r.status === "added")) onAdded?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title={campaignName ? `Add contacts to ${campaignName}` : "Add contacts"}
      onClose={onClose}
      size="wide"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Done
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={picked.size === 0 || busy}
            onClick={() => void add()}
          >
            {busy ? "Adding…" : picked.size > 1 ? `Add ${picked.size} contacts` : "Add contact"}
          </button>
        </>
      }
    >
      <div className="cm-add">
        <input
          type="search"
          className="cm-add-search"
          placeholder="Search by name, email or company"
          aria-label="Search contacts"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {err ? <div className="error">{err}</div> : null}
        <AddResults
          results={results}
          note={note}
          campaignId={campaignId}
          onOverridden={(r, n) => {
            setResults((prev) => mergeResult(prev, r));
            if (n) setNote(n);
            if (r.status === "added") {
              setHits((prev) =>
                prev.map((h) => (h.id === r.contact_id ? { ...h, member_status: "targeted" } : h)),
              );
              onAdded?.();
            }
          }}
        />
        {dq.length < 2 ? (
          <p className="hint">Type at least 2 characters.</p>
        ) : searching ? (
          <p className="hint">Searching…</p>
        ) : hits.length === 0 ? (
          <p className="hint">No contacts match “{dq}”.</p>
        ) : (
          <ul className="cm-add-list">
            {hits.map((c) => {
              const member = Boolean(c.member_status);
              const checked = picked.has(c.id);
              const rel = c.relationship && c.relationship !== "cold" ? c.relationship : null;
              return (
                <li key={c.id}>
                  <label className={`cm-add-row${member ? " is-member" : ""}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={member}
                      onChange={() => toggle(c)}
                    />
                    <span className="cm-add-main">
                      <span className="cm-add-name">{c.full_name || "Unnamed contact"}</span>
                      <span className="cm-add-sub">
                        {[c.email, c.account_name].filter(Boolean).join(" · ") || "—"}
                      </span>
                    </span>
                    <span className="cm-add-tags">
                      {rel ? (
                        <span className={`chip chip-rel-${rel}`}>{relationshipLabel(rel)}</span>
                      ) : null}
                      {member ? (
                        <span className={statusChip(c.member_status || "member")}>
                          on campaign · {c.member_status}
                        </span>
                      ) : null}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}

/** Campaign drawer section: the "Add contacts" entry point. */
export function CampaignAddContactsSection({
  campaignId,
  campaignName,
  onAdded,
}: {
  campaignId: string;
  campaignName?: string | null;
  onAdded?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  return (
    <section className="drawer-section cm-add-section">
      <div className="cm-add-section-head">
        <h3>Members</h3>
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
          Add contacts
        </button>
      </div>
      <p className="hint">
        Add people who are already in Cockpit. Adding sends nothing.
      </p>
      {open ? (
      <AddContactsToCampaignModal
        campaignId={campaignId}
        campaignName={campaignName}
        open
        onAdded={() => setDirty(true)}
        onClose={() => {
          setOpen(false);
          // Refresh the member list once, on close, so the modal's own
          // results stay on screen while the operator reads them.
          if (dirty) {
            setDirty(false);
            onAdded?.();
          }
        }}
      />
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ *
 * Contact → search campaigns → add to one
 * ------------------------------------------------------------------ */

export function AddToCampaignModal({
  contactId,
  contactName,
  open,
  onClose,
  onAdded,
}: {
  contactId: string;
  contactName?: string | null;
  open: boolean;
  onClose: () => void;
  onAdded?: () => void;
}) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim());
  const [options, setOptions] = useState<CampaignOption[]>([]);
  const [searchedQ, setSearchedQ] = useState<string | null>(null);
  const [pick, setPick] = useState<CampaignOption | null>(null);
  const [results, setResults] = useState<Labeled[]>([]);
  const [resultCampaign, setResultCampaign] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const label = contactName || "This contact";

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    apiGet<{ campaigns: CampaignOption[] }>(
      `/cockpit/api/contacts/${contactId}/campaign-options${dq ? `?q=${encodeURIComponent(dq)}` : ""}`,
    )
      .then((res) => {
        if (cancelled) return;
        setOptions(res.campaigns || []);
        setSearchedQ(dq);
      })
      .catch((e) => {
        if (cancelled) return;
        setErr(e instanceof Error ? e.message : String(e));
        setSearchedQ(dq);
      });
    return () => {
      cancelled = true;
    };
  }, [open, contactId, dq]);
  const searching = searchedQ !== dq;

  async function add() {
    if (!pick) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await postAdd(pick.id, [contactId]);
      setResults(res.results.map((r) => ({ ...r, label })));
      setResultCampaign(pick.id);
      setNote(res.sending_list_note);
      const r0 = res.results[0];
      if (r0 && (r0.status === "added" || r0.status === "already_member")) {
        setOptions((prev) =>
          prev.map((o) =>
            o.id === pick.id ? { ...o, member_status: r0.member_status || "targeted" } : o,
          ),
        );
        setPick(null);
      }
      if (r0?.status === "added") onAdded?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title={contactName ? `Add ${contactName} to a campaign` : "Add to campaign"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Done
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!pick || busy}
            onClick={() => void add()}
          >
            {busy ? "Adding…" : pick ? `Add to ${pick.name || "campaign"}` : "Add"}
          </button>
        </>
      }
    >
      <div className="cm-add">
        <input
          type="search"
          className="cm-add-search"
          placeholder="Search campaigns by name"
          aria-label="Search campaigns"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {err ? <div className="error">{err}</div> : null}
        {resultCampaign ? (
          <AddResults
            results={results}
            note={note}
            campaignId={resultCampaign}
            onOverridden={(r, n) => {
              setResults((prev) => mergeResult(prev, r));
              if (n) setNote(n);
              if (r.status === "added") {
                setOptions((prev) =>
                  prev.map((o) =>
                    o.id === resultCampaign ? { ...o, member_status: "targeted" } : o,
                  ),
                );
                onAdded?.();
              }
            }}
          />
        ) : null}
        {searching && options.length === 0 ? (
          <p className="hint">Searching…</p>
        ) : options.length === 0 ? (
          <p className="hint">
            {dq ? `No open campaigns match “${dq}”.` : "No open campaigns."}
          </p>
        ) : (
          <ul className="cm-add-list" role="radiogroup" aria-label="Campaigns">
            {options.map((o) => {
              const member = Boolean(o.member_status);
              return (
                <li key={o.id}>
                  <label className={`cm-add-row${member ? " is-member" : ""}`}>
                    <input
                      type="radio"
                      name={`cm-pick-${contactId}`}
                      checked={pick?.id === o.id}
                      disabled={member}
                      onChange={() => setPick(o)}
                    />
                    <span className="cm-add-main">
                      <span className="cm-add-name">{o.name || "Untitled campaign"}</span>
                      <span className="cm-add-sub">
                        {[o.status, o.newsletter ? "newsletter" : null]
                          .filter(Boolean)
                          .join(" · ") || "—"}
                      </span>
                    </span>
                    <span className="cm-add-tags">
                      {member ? (
                        <span className={statusChip(o.member_status || "member")}>
                          already on · {o.member_status}
                        </span>
                      ) : null}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}

/** Contact drawer entry point. */
export function ContactAddToCampaignButton({
  contactId,
  contactName,
  onAdded,
}: {
  contactId: string;
  contactName?: string | null;
  onAdded?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  return (
    <section className="drawer-section cm-add-section">
      <div className="cm-add-section-head">
        <h3>Campaigns</h3>
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
          Add to campaign
        </button>
      </div>
      {open ? (
      <AddToCampaignModal
        contactId={contactId}
        contactName={contactName}
        open
        onAdded={() => setDirty(true)}
        onClose={() => {
          setOpen(false);
          if (dirty) {
            setDirty(false);
            onAdded?.();
          }
        }}
      />
      ) : null}
    </section>
  );
}
