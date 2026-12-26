"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiGet } from "@/lib/api/client";

/**
 * The one entity-reference picker (2026-08-10, task 234e3c5f — the operator, 2026-07-31:
 * *"never hand-type an id again"*).
 *
 * Every place Cockpit edits a reference from one entity to another — a contact's
 * account, a project's deal/campaign/client account, a territory's parent, a
 * task's project — used to be one of three things: a raw uuid text box, a raw
 * slug text box, or nothing at all. This replaces all three with type-to-search.
 *
 * It supersedes `AccountPicker` and `RecordPicker`, which are now thin wrappers
 * over it (kept so their callers and tests are untouched). Those two were
 * deliberately separate from each other — the earlier reasoning was that folding
 * two payload shapes behind a `kind` prop "buys nothing except a branch in every
 * render path". That held for two. It stops holding at seven reference fields
 * across four forms, where the cost of N copies is not the branch but the
 * behaviour contract silently diverging between them — and the contract is the
 * part that stops a picker from destroying a link.
 *
 * The contract, unchanged from those two and enforced here once:
 *
 *  - **The committed value is resolved to a label on mount**, via `?ids=` or
 *    `?slugs=`. A value rendered as a bare uuid — or as blank, because the row
 *    is not in the first page of results — trains the operator to clear it.
 *  - **Typing NEVER writes.** The committed value changes only on an explicit
 *    pick or an explicit Clear. Free text matching nothing leaves the field
 *    exactly as it was, so an abandoned search cannot null out a relationship.
 *  - **It links, it never creates.** No match is a dead end with an explanation,
 *    not an invitation to mint a row from a search box.
 *
 * ## Two key modes
 *
 * `valueKey` says what the *committed* value is, because Cockpit's two write
 * paths disagree and neither is wrong:
 *  - `"id"`   — `ProjectEditForm` PATCHes real uuids (`/cockpit/api/projects/:id`).
 *  - `"slug"` — `EntityDbEditForm` / `EntityCreateModal` submit the `{ slug }`
 *    shorthand that `lib/api/entityWrite.ts` resolves server-side.
 *
 * `resolveId` covers the gap between them: a slug-mode field whose record has no
 * pre-resolved `<base>_slug` alias (only the newer FK columns have one) still
 * holds a uuid, and passing it here renders the right label instead of an empty
 * box. It is used for DISPLAY ONLY — it never becomes the committed value, so a
 * form the operator does not touch stays undirty and writes nothing.
 */

export type EntitySelectTable =
  | "accounts"
  | "contacts"
  | "deals"
  | "projects"
  | "campaigns"
  | "territories";

export type EntityOption = {
  id: string;
  name: string | null;
  slug: string | null;
  /** Whatever tells two same-named rows apart — a domain, stage, status, email. */
  secondary: string | null;
};

type SearchResponse = { records?: EntityOption[] };

/** Singular noun for the "no match" copy, so it reads as English. */
const NOUN: Record<EntitySelectTable, string> = {
  accounts: "account",
  contacts: "contact",
  deals: "deal",
  projects: "project",
  campaigns: "campaign",
  territories: "territory",
};

/** What each table is searchable BY, so the placeholder tells the truth. */
const SEARCH_BY: Record<EntitySelectTable, string> = {
  accounts: "name, domain or slug",
  contacts: "name or slug",
  deals: "name or slug",
  projects: "name or slug",
  campaigns: "name or slug",
  territories: "name or slug",
};

/**
 * Accounts keep their own route: it selects the account-specific `domain` column
 * and carries the 1,372-row argument for predictive-over-`<select>`. Both routes
 * return the same `records` option shape, so this is the only place that differs.
 */
function endpoint(table: EntitySelectTable, params: string): string {
  return table === "accounts"
    ? `/cockpit/api/accounts/search?${params}`
    : `/cockpit/api/records/search?table=${table}&${params}`;
}

export function EntitySelect({
  label,
  table,
  value,
  onChange,
  valueKey = "id",
  resolveId,
  hint,
  disabled = false,
  inputId,
}: {
  label: string;
  table: EntitySelectTable;
  /** The committed value — a uuid or a slug per `valueKey`; "" for none. */
  value: string;
  onChange: (value: string) => void;
  /** Which key the committed value is. Defaults to "id". */
  valueKey?: "id" | "slug";
  /** Display-only fallback uuid, for a slug-mode field with no slug alias. */
  resolveId?: string | null;
  hint?: string;
  disabled?: boolean;
  inputId?: string;
}) {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<EntityOption[]>([]);
  const [selected, setSelected] = useState<EntityOption | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const noun = NOUN[table];

  /** The key this picker resolves and reports — the committed value's key. */
  const keyOf = useCallback(
    (opt: EntityOption): string => (valueKey === "slug" ? opt.slug || "" : opt.id),
    [valueKey],
  );

  // A slug-mode field whose record carries only the uuid still has something to
  // show. `value` wins when set; `resolveId` is the fallback, display only.
  const lookup = useMemo(() => {
    if (value) return { param: valueKey === "slug" ? "slugs" : "ids", key: value };
    if (resolveId) return { param: "ids", key: resolveId };
    return null;
  }, [value, valueKey, resolveId]);

  // Resolve the committed value to a label. Re-runs whenever it changes —
  // including back to "" — so the display can never lag the value.
  useEffect(() => {
    let cancelled = false;
    if (!lookup) {
      setSelected(null);
      return;
    }
    if (selected && keyOf(selected) === lookup.key) return;
    void (async () => {
      try {
        const res = await apiGet<SearchResponse>(
          endpoint(table, `${lookup.param}=${encodeURIComponent(lookup.key)}`),
        );
        if (cancelled) return;
        // A key that resolves to nothing (deleted row, bad slug) must still show
        // as SET — falling back to the raw key beats rendering an empty field
        // that reads as "no link" and invites re-picking over a live one.
        setSelected(
          res.records?.[0] ?? {
            id: lookup.param === "ids" ? lookup.key : "",
            name: null,
            slug: lookup.param === "slugs" ? lookup.key : null,
            secondary: null,
          },
        );
      } catch {
        if (!cancelled) {
          setSelected({
            id: lookup.param === "ids" ? lookup.key : "",
            name: null,
            slug: lookup.param === "slugs" ? lookup.key : null,
            secondary: null,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [lookup, table, selected, keyOf]);

  const search = useCallback(
    async (q: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiGet<SearchResponse>(
          endpoint(table, `q=${encodeURIComponent(q)}`),
        );
        setOptions(res.records ?? []);
      } catch (e) {
        setOptions([]);
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [table],
  );

  // Debounced: one request per pause in typing, not one per keystroke.
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void search(query), 180);
    return () => clearTimeout(t);
  }, [query, open, search]);

  // Close on an outside click, so an open list does not sit over the rest of the
  // form after the operator has moved on.
  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  function pick(opt: EntityOption) {
    const next = keyOf(opt);
    // A slug-mode pick on a row with no slug would commit "" — i.e. silently
    // CLEAR the field. Refuse instead, and say why.
    if (!next) {
      setError(
        `That ${noun} has no slug yet, so it cannot be linked by slug. Nothing was changed.`,
      );
      return;
    }
    setSelected(opt);
    onChange(next);
    setQuery("");
    setOpen(false);
    setError(null);
  }

  const hasValue = Boolean(value) || Boolean(resolveId);
  const selectedLabel = selected
    ? selected.name || selected.slug || selected.id || value
    : null;

  return (
    <div className="field entity-select account-picker" ref={boxRef}>
      <span>{label}</span>

      {hasValue ? (
        <div className="entity-select-current account-picker-current">
          <span className="chip" title={selected?.secondary || value || resolveId || ""}>
            {selectedLabel ?? "…"}
            {selected?.secondary ? (
              <span className="hint"> · {selected.secondary}</span>
            ) : null}
          </span>
          <button
            type="button"
            className="btn btn-tiny"
            disabled={disabled}
            onClick={() => {
              onChange("");
              setSelected(null);
              setOpen(false);
            }}
          >
            Clear
          </button>
          <button
            type="button"
            className="btn btn-tiny"
            disabled={disabled}
            onClick={() => {
              setOpen(true);
              setQuery("");
            }}
          >
            Change
          </button>
        </div>
      ) : null}

      {!hasValue || open ? (
        <input
          id={inputId}
          type="text"
          value={query}
          disabled={disabled}
          placeholder={`Type to search ${table} by ${SEARCH_BY[table]}…`}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          // Enter would otherwise submit the surrounding form mid-search.
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault();
            if (e.key === "Escape") setOpen(false);
          }}
        />
      ) : null}

      {open ? (
        <div className="entity-select-list account-picker-list">
          {loading ? <p className="task-desc">Searching…</p> : null}
          {error ? <div className="error">{error}</div> : null}
          {!loading && !error && options.length === 0 ? (
            <p className="task-desc">
              No {noun} matches “{query}”. Nothing was changed — this picker links
              an existing {noun}, it never creates one.
            </p>
          ) : null}
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              className="entity-select-option account-picker-option"
              onClick={() => pick(o)}
            >
              <span className="asummary">{o.name || o.slug || o.id}</span>
              {o.secondary ? <span className="hint">{o.secondary}</span> : null}
            </button>
          ))}
        </div>
      ) : null}

      {hint ? <p className="task-desc drawer-footnote">{hint}</p> : null}
    </div>
  );
}
