import { redirect } from "next/navigation";
import {
  readTaskFirstFlag,
  resolveTaskFirst,
  TASK_FIRST_USER_PREF_KEY,
} from "@/lib/taskFirstFlag";
import { createClient } from "@/lib/supabase/server";

// Projects left the sidebar (T#######): the project table is the List view on
// Desks. Route stays unlisted so old deep links (`?open=`, `?rel=`, filters)
// still land (T####### B1: portfolio when task-first is on).
export default async function ProjectsRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();

  const meta = (user?.user_metadata as Record<string, unknown> | undefined) ?? {};
  const taskFirst = user
    ? resolveTaskFirst(
        meta[TASK_FIRST_USER_PREF_KEY],
        await readTaskFirstFlag(sb),
      )
    : false;

  if (!taskFirst) {
    const qs = new URLSearchParams({ view: "list" });
    const open = sp.open;
    if (typeof open === "string") qs.set("open", open);
    else if (Array.isArray(open)) {
      for (const v of open) qs.append("open", v);
    }
    redirect(`/desks?${qs.toString()}`);
  }

  const qs = new URLSearchParams();
  for (const [key, val] of Object.entries(sp)) {
    if (val == null) continue;
    if (Array.isArray(val)) {
      for (const v of val) qs.append(key, v);
    } else {
      qs.set(key, val);
    }
  }

  const explicitView = typeof sp.view === "string" ? sp.view : undefined;
  if (!explicitView) {
    qs.set("view", taskFirst ? "portfolio" : "list");
  }

  redirect(`/desks?${qs.toString()}`);
}