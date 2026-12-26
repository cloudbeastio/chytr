"use client";

/**
 * Pin button for drawer chrome (New UI Pinned list, T#######). One component
 * for every drawer that offers pinning — EntityDrawer and the /tasks
 * TaskDrawer — so the label, aria state and save path never drift apart.
 *
 * Renders nothing when the New UI is off (the nav store is disabled) or when
 * there is no link to pin yet.
 */

import { togglePinned, useNavItems } from "@/components/navItemsStore";
import { isPinned } from "@/lib/navPrefs";

export function DrawerPinButton({
  href,
  label,
}: {
  href: string | null;
  /** Called at click time, so the label is the record's current name. */
  label: () => string;
}) {
  const navItems = useNavItems();
  if (!navItems.enabled || !href) return null;
  const pinned = isPinned(navItems.pins, href);
  return (
    <button
      type="button"
      className="btn btn-ghost drawer-pin"
      aria-pressed={pinned}
      onClick={() => void togglePinned({ href, label: label() || href })}
      title={pinned ? "Unpin from sidebar" : "Pin to sidebar"}
    >
      {pinned ? "Pinned" : "Pin"}
    </button>
  );
}
