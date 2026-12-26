"use client";

import { EntitySelect } from "@/components/EntitySelect";

/**
 * Predictive picker for a deal or campaign link (2026-08-09, task dce44e94).
 *
 * As of 2026-08-10 (task 234e3c5f) this is a thin wrapper over the shared
 * `EntitySelect`. It was originally written as a deliberate sibling of
 * `AccountPicker` rather than a generalisation of it, on the reasoning that
 * folding two payload shapes behind one prop "buys nothing except a branch in
 * every render path". That was right for two components and stopped being right
 * at seven reference fields across four forms — at that count the cost is not
 * the branch, it is the shared behaviour contract drifting between N copies, and
 * that contract is the whole reason a picker cannot silently destroy a link:
 *
 *  - **The committed id is resolved to a label on mount.** A value rendered as a
 *    bare uuid — or blank, because the row is past the first page — trains the
 *    operator to clear it.
 *  - **Typing NEVER writes.** The committed value changes only on an explicit
 *    pick or an explicit Clear, so an abandoned search cannot null a link.
 *
 * Kept (not deleted) because `ProjectEditForm` mounts it by name and the table
 * prop reads well there.
 */

export type RecordOption = {
  id: string;
  name: string | null;
  /** Whatever tells two same-named rows apart — a deal's stage, a campaign's status. */
  secondary: string | null;
};

export function RecordPicker({
  label,
  table,
  value,
  onChange,
  hint,
}: {
  label: string;
  table: "deals" | "campaigns";
  /** The committed record id, or "" for none. */
  value: string;
  onChange: (id: string) => void;
  hint?: string;
}) {
  return (
    <EntitySelect
      label={label}
      table={table}
      valueKey="id"
      value={value}
      onChange={onChange}
      hint={hint}
    />
  );
}
