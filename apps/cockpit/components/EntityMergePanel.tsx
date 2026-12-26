"use client";

import { useState } from "react";
import { EntitySelect } from "@/components/EntitySelect";
import { apiSend } from "@/lib/api/client";
import {
  mergeApprovalEffect,
  mergeIrreversibilityWarning,
  num,
  singularMergeNoun,
  type EntityMergeMintReceipt,
  type EntityMergeTable,
} from "@/lib/entityMergeMint";

/**
 * Drawer Merge… affordance for accounts + contacts.
 *
 * Mirrors `ProjectCleanupPanel`'s merge dialog: pick the other row, choose
 * survivor, confirm irreversibility, mint a pending `graph_entity_merge`
 * card. Does NOT execute the merge — the operator's approve-click does.
 */
export function EntityMergePanel({
  table,
  recordId,
  recordName,
}: {
  table: EntityMergeTable;
  recordId: string;
  recordName: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [otherId, setOtherId] = useState("");
  const [survivor, setSurvivor] = useState<"this" | "other">("this");
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<EntityMergeMintReceipt | null>(null);

  const noun = singularMergeNoun(table);
  const thisLabel = recordName?.trim() || recordId;
  const warning = mergeIrreversibilityWarning(table);
  const effect = mergeApprovalEffect(table);

  async function onMint() {
    if (!otherId || !confirmed) return;
    setBusy(true);
    setError(null);
    setReceipt(null);
    try {
      const winner_id = survivor === "this" ? recordId : otherId;
      const loser_id = survivor === "this" ? otherId : recordId;
      const res = await apiSend<EntityMergeMintReceipt>(
        `/cockpit/api/entities/${table}/${recordId}/merge`,
        "POST",
        {
          winner_id,
          loser_id,
          note: note.trim() || undefined,
        },
      );
      setReceipt(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="drawer-section cleanup-section">
      <h3>Merge</h3>
      <p className="task-desc">
        Submit a merge of this {noun} with another for final approval. The
        button mints a pending <code>graph_entity_merge</code> card — it does
        not merge. Approving that card in Approvals is what executes.
      </p>

      <div className="cleanup-actions">
        <button
          type="button"
          className="btn"
          onClick={() => {
            setOpen((v) => !v);
            setError(null);
          }}
        >
          {open ? "Cancel merge" : "Merge…"}
        </button>
      </div>

      {open ? (
        <div className="cleanup-dialog">
          <h4 className="drawer-subhead">Merge {noun}</h4>
          <p className="binding-bad">⚠️ {warning}</p>
          <p className="binding-bad">⚠️ {effect}</p>

          <EntitySelect
            label={`Merge with ${noun}`}
            table={table}
            value={otherId}
            onChange={(v) => {
              setOtherId(v);
              setReceipt(null);
            }}
            valueKey="id"
            hint={`Search by ${table === "accounts" ? "name, domain or slug" : "name or email"}. This ${noun} is excluded after pick — pick a different row.`}
          />

          {otherId && otherId === recordId ? (
            <div className="error">
              Pick a different {noun} — cannot merge a row into itself.
            </div>
          ) : null}

          <label className="field">
            <span>Which one survives?</span>
            <select
              value={survivor}
              onChange={(e) => setSurvivor(e.target.value as "this" | "other")}
            >
              <option value="this">
                This {noun} — &quot;{thisLabel}&quot; wins
              </option>
              <option value="other">
                The other {noun} wins{otherId ? ` — ${otherId.slice(0, 8)}…` : ""}
              </option>
            </select>
          </label>

          {otherId && otherId !== recordId ? (
            <p className="task-desc">
              <strong>
                &quot;{survivor === "this" ? "the other row" : thisLabel}&quot;
              </strong>{" "}
              would be reparented onto{" "}
              <strong>
                &quot;{survivor === "this" ? thisLabel : "the other row"}&quot;
              </strong>
              {table === "accounts"
                ? " and then deleted."
                : " and then tombstoned."}
            </p>
          ) : null}

          <label className="field">
            <span>Note (optional)</span>
            <textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Why these two are the same identity…"
            />
          </label>

          <label className="field checkbox">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>
              I understand approving the minted card will execute this{" "}
              {noun} merge
              {table === "accounts" ? " and delete the loser" : ""}.
            </span>
          </label>

          <button
            type="button"
            className="btn danger"
            disabled={
              busy || !otherId || otherId === recordId || !confirmed
            }
            onClick={() => void onMint()}
          >
            {busy ? "Submitting…" : "Submit merge for approval"}
          </button>

          {error ? <div className="error">{error}</div> : null}
          {receipt ? (
            <p className="binding-ok">
              {receipt.already_pending
                ? "A pending merge card for this exact pair already exists — not minted again."
                : "Pending merge card submitted. Nothing merged yet."}{" "}
              Approval <code>{receipt.approval_id}</code>
              {receipt.child_counts
                ? ` · ${num(receipt.child_counts._total)} child row(s) would move.`
                : null}
              {receipt.winner_matches_rule === false ? (
                <>
                  {" "}
                  <strong className="binding-bad">
                    Producer disagreed with propose_merge_winner — check the
                    card before approving.
                  </strong>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
