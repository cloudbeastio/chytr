import { prLinkFromApproval, type PrLink } from "@/lib/prLink";

/**
 * "View PR ↗" — the prominent link on any approval card whose
 * `metadata.pr_url` is set (the operator, 2026-08-09). Renders nothing when the card
 * fronts no PR, so every consumer can drop it in unconditionally.
 *
 * Shared by `ApprovalsList` (list card), `SwipeCard` (deck card face) and
 * `SwipeDetail` (detail stack) so the three surfaces can't disagree about what
 * a PR card looks like. Opens in a new tab — this button never merges anything
 * (merge authority is the task↔PR-lifecycle D-the operator gates).
 */
export function PrLinkButton({
  approval,
  className = "btn",
  onClick,
  onPointerDown,
}: {
  approval: { metadata?: Record<string, unknown> | null };
  className?: string;
  /** Deck cards stop the gesture from falling through to the drag/tap handler. */
  onClick?: (e: React.MouseEvent) => void;
  onPointerDown?: (e: React.PointerEvent) => void;
}) {
  const link: PrLink | null = prLinkFromApproval(approval);
  if (!link) return null;
  return (
    <a
      className={`${className} pr-link`}
      href={link.url}
      target="_blank"
      rel="noreferrer"
      title={link.url}
      onClick={onClick}
      onPointerDown={onPointerDown}
    >
      View PR <span className="pr-link-ref mono">{link.label}</span> ↗
    </a>
  );
}
