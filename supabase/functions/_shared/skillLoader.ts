/**
 * Fetch routine SKILL.md from cb-routines GitHub (raw). Fallback bundle for routines not yet mirrored remotely.
 */
import { bundledRoutineSkillOrNull, repoLocalRoutineSkillOrNull } from "./routineSkillBundles/routineSkillsBundle.ts";
import { deployConfig } from "./integrationSecret.ts";

const DEFAULT_REPO = `${deployConfig("GITHUB_ORG", "your-org")}/cb-routines`;
const DEFAULT_REF = "main";
const FETCH_TIMEOUT_MS = 25_000;

export function skillMarkdownPath(slug: string): string {
  return `skills/${slug}/SKILL.md`;
}

/**
 * `opts.ref` pins a git ref for this one read. Callers MUST pass it here rather
 * than via `Deno.env.set("CB_ROUTINES_REF", …)`: the Supabase Edge runtime
 * rejects `Deno.env.set` with "NotSupported: The operation is not supported",
 * which is what broke cb-activity-classifier on every cron fire from
 * 2026-09-22 (T#######).
 */
export async function readSkillContent(slug: string, opts: { ref?: string } = {}): Promise<string> {
  // Repo-canonical skills ship in the function bundle: no fetch, no 404 fallback warning.
  // `ref` does not apply — the deploy is the pin. CB_ROUTINES_SKILL_BASE_URL still wins
  // so an operator can point a run at an alternate copy explicitly.
  const local = repoLocalRoutineSkillOrNull(slug);
  if (local !== null && (Deno.env.get("CB_ROUTINES_SKILL_BASE_URL") ?? "").trim() === "") {
    return local;
  }
  const repo = (Deno.env.get("CB_ROUTINES_REPO") ?? DEFAULT_REPO).trim();
  const ref = ((opts.ref ?? "").trim() || (Deno.env.get("CB_ROUTINES_REF") ?? "").trim() || DEFAULT_REF);
  const base = (Deno.env.get("CB_ROUTINES_SKILL_BASE_URL") ?? "").trim();
  const path = skillMarkdownPath(slug);
  const url = base !== ""
    ? `${base.replace(/\/$/, "")}/${path}`
    : `https://raw.githubusercontent.com/${repo}/${ref}/${path}`;

  const ac = new AbortController();
  const to = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        signal: ac.signal,
        headers: { Accept: "text/plain,text/markdown,*/*" },
      });
    } catch (e) {
      const fb = bundledRoutineSkillOrNull(slug);
      if (fb !== null) {
        console.warn(
          JSON.stringify({ evt: "routine_skill_network_fallback", slug, url, err: String(e) }),
        );
        return fb;
      }
      throw e;
    }

    if (res.ok) {
      return await res.text();
    }

    const fbMiss = bundledRoutineSkillOrNull(slug);
    if (fbMiss !== null && res.status === 404) {
      console.warn(JSON.stringify({ evt: "routine_skill_404_github_fallback", slug, url }));
      return fbMiss;
    }

    throw new Error(`skill_fetch_${res.status}:${url}`);
  } finally {
    clearTimeout(to);
  }
}
