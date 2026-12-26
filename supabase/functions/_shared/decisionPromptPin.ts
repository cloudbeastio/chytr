/**
 * Step 0: resolve cb-routines SKILL ref + content SHA for calibration (D4).
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { sha256Hex } from "./hash.ts";
import { readSkillContent, skillMarkdownPath } from "./skillLoader.ts";
import { deployConfig } from "./integrationSecret.ts";
import { errorMessage } from "./errorSerialize.ts";

export type PromptPinResult = {
  slug: string;
  repo: string;
  gitRef: string;
  contentSha256: string;
  path: string;
};

async function resolveGitRef(sb: SupabaseClient, slug: string): Promise<string> {
  const envRef = (Deno.env.get("CB_ROUTINES_REF") ?? "").trim();
  if (envRef) return envRef;

  // decisions.* is not exposed via PostgREST — public wrapper (T#######).
  const { data, error } = await sb.rpc("decisions_prompt_pin_get", { p_slug: slug });
  if (error) {
    console.warn(JSON.stringify({ evt: "prompt_pin_db_miss", slug, err: errorMessage(error) }));
  }
  if (typeof data === "string" && data.trim()) return data.trim();

  return "main";
}

/** Load skill with pinned ref; persist SHA via public.decisions_prompt_pin_upsert. */
export async function loadPinnedSkill(
  sb: SupabaseClient,
  slug: string,
): Promise<PromptPinResult> {
  const repo = (Deno.env.get("CB_ROUTINES_REPO") ?? `${deployConfig("GITHUB_ORG", "your-org")}/cb-routines`).trim();
  const gitRef = await resolveGitRef(sb, slug);
  // Pass the ref explicitly — Deno.env.set is not supported on the Supabase
  // Edge runtime and threw on every call (T#######).
  const text = await readSkillContent(slug, { ref: gitRef });
  const contentSha256 = await sha256Hex(text);
  const path = skillMarkdownPath(slug);

  try {
    const { error } = await sb.rpc("decisions_prompt_pin_upsert", {
      p_slug: slug,
      p_repo: repo,
      p_git_ref: gitRef,
      p_content_sha256: contentSha256,
      p_pinned_by: "decision-engine",
    });
    if (error) {
      console.warn(JSON.stringify({ evt: "prompt_pin_upsert_skip", slug, err: errorMessage(error) }));
    }
  } catch (e) {
    console.warn(JSON.stringify({ evt: "prompt_pin_upsert_skip", slug, err: errorMessage(e) }));
  }

  return { slug, repo, gitRef, contentSha256, path };
}
