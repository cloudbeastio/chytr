import { redirect } from "next/navigation";

/**
 * Timeline → Calendar rename (T#######). `/timeline` stays as a redirect so
 * old bookmarks/links keep working; the surface itself lives at `/calendar`
 * now (components/ops/CalendarPanel.tsx).
 */
export default function TimelinePage() {
  redirect("/calendar");
}
