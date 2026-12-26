import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveNewUi, NEW_UI_USER_PREF_KEY } from "@/lib/capabilityRegistry";
import { readFourDestinationsFlag } from "@/lib/homeData";
import {
  resolveTaskFirst,
  readTaskFirstFlag,
  TASK_FIRST_USER_PREF_KEY,
} from "@/lib/taskFirstFlag";
import { DEFAULT_HOME_PATH } from "@/lib/auth/loginCallback";

export type AppHomePathFlags = {
  cockpitHomeEnv?: string;
  newUi: boolean;
  taskFirst: boolean;
};

/** COCKPIT_HOME wins; task-first + four-destinations UI → /home; else Approvals default. */
export function resolveAppHomePathFromFlags(flags: AppHomePathFlags): string {
  const env = flags.cockpitHomeEnv ?? process.env.COCKPIT_HOME;
  if (env === "deck") return "/approvals?view=deck";
  if (env === "dash") return "/dash";
  if (env === "tasks") return "/tasks";
  if (flags.newUi && flags.taskFirst) return "/home";
  return DEFAULT_HOME_PATH;
}

export async function resolveAppHomePathForUser(
  sb: SupabaseClient,
  user: { id: string; user_metadata?: Record<string, unknown> | null },
): Promise<string> {
  const meta = user.user_metadata ?? undefined;
  const [globalNewUi, globalTaskFirst] = await Promise.all([
    readFourDestinationsFlag(sb),
    readTaskFirstFlag(sb),
  ]);
  const newUi = resolveNewUi(meta?.[NEW_UI_USER_PREF_KEY], globalNewUi);
  const taskFirst = resolveTaskFirst(meta?.[TASK_FIRST_USER_PREF_KEY], globalTaskFirst);
  return resolveAppHomePathFromFlags({ newUi, taskFirst });
}