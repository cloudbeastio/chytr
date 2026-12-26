"use client";

import { EntitySelect } from "@/components/EntitySelect";

/**
 * Predictive account picker (the operator, 2026-08-07: *"in the edit project it needs a
 * dropdown for account — or predictive search"*).
 *
 * As of 2026-08-10 (task 234e3c5f) this is a thin wrapper over the shared
 * `EntitySelect`, which now backs every entity-reference field in Cockpit. The
 * component is kept rather than deleted because `ProjectEditForm` mounts it four
 * times and the name says exactly what that form means; what moved is the
 * implementation, not the contract. That contract is unchanged and now lives in
 * one place:
 *
 *  - **The selected id is resolved to a label on mount.** A picker that renders
 *    its existing value as a bare uuid (or blank, because the row is past the
 *    first page) trains the operator to clear it, and clearing an account is a
 *    silent relationship edit.
 *  - **Typing NEVER writes.** The committed value changes only on an explicit
 *    pick or an explicit Clear.
 *
 * The rationale for predictive-over-`<select>` also stands: cb-main holds 1,372
 * accounts, which is a list you scroll past, not a control you use.
 */

export type AccountOption = {
  id: string;
  name: string | null;
  domain: string | null;
  slug: string | null;
};

export function AccountPicker({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  /** The committed account id, or "" for none. */
  value: string;
  onChange: (id: string) => void;
  hint?: string;
}) {
  return (
    <EntitySelect
      label={label}
      table="accounts"
      valueKey="id"
      value={value}
      onChange={onChange}
      hint={hint}
    />
  );
}
