import { redirect } from "next/navigation";

/**
 * Legacy Goose URL — deck now lives on `/approvals?view=deck` (the operator, 2026-08-11).
 * Keep this route so bookmarks + `COCKPIT_HOME=deck` land on the same surface.
 */
export default function DeckPage() {
  redirect("/approvals?view=deck");
}
