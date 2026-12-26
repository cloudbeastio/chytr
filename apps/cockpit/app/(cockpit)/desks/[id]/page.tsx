import { redirect } from "next/navigation";
import { Suspense } from "react";
import { DeskPage } from "@/components/desk/DeskPage";
import {
  deskPageLinkAllowed,
  legacyDeskDrawerHref,
} from "@/lib/desk/deskViews";
import {
  readTaskFirstFlag,
  resolveTaskFirst,
  TASK_FIRST_USER_PREF_KEY,
} from "@/lib/taskFirstFlag";
import { createClient } from "@/lib/supabase/server";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function DeskProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  const { id } = await params;
  const deskId = (id ?? "").trim().toLowerCase();
  if (!UUID_RE.test(deskId)) {
    redirect("/desks?view=list");
  }

  const meta = (user.user_metadata as Record<string, unknown> | undefined) ?? {};
  const taskFirst = resolveTaskFirst(
    meta[TASK_FIRST_USER_PREF_KEY],
    await readTaskFirstFlag(sb),
  );

  if (!taskFirst) {
    redirect(legacyDeskDrawerHref(deskId));
  }

  const { data, error } = await sb.rpc("cockpit_project_detail", {
    p_project_id: deskId,
  });
  if (!error && data && data.ok !== false) {
    const pType =
      typeof data.project?.project_type === "string"
        ? data.project.project_type
        : null;
    if (!deskPageLinkAllowed(pType)) {
      redirect(legacyDeskDrawerHref(deskId));
    }
  }

  return (
    <Suspense fallback={null}>
      <DeskPage deskId={deskId} />
    </Suspense>
  );
}