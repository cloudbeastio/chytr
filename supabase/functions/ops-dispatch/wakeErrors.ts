/** What went wrong with a wake call and what to do, for the person who runs the install. Pure. */
export function explainWakeError(
  runtimeType: string | null,
  httpStatus: number,
  body: string,
  fetchError?: string | null,
): string {
  const claude = runtimeType === "claude_ccr" || runtimeType === "claude_ccma";
  const cursor = runtimeType === "cursor_cloud" || runtimeType === "cursor_automation";
  const who = claude ? "Claude" : cursor ? "Cursor" : "The agent's address";
  let said = body;
  try {
    const j = JSON.parse(body);
    said = j?.error?.message ?? j?.message ?? body;
  } catch { /* not JSON */ }
  said = String(said).replace(/\s+/g, " ").trim().slice(0, 160);

  if (fetchError && /timeout|timed out|abort/i.test(fetchError)) {
    return `${who} did not answer in 55 seconds. It may still have started a run; check there before you try again.`;
  }
  if (fetchError) return `Could not reach ${who}: ${fetchError.slice(0, 120)}. Check the address under Agents.`;
  if (httpStatus === 401 || httpStatus === 403) {
    if (claude) {
      return "Claude refused the token. Open the routine in Claude Code, generate a new API trigger token and paste it under Agents.";
    }
    return cursor
      ? "Cursor refused the key. Check the key under Integrations or the token under Agents."
      : "The agent's address refused the token. Paste a new one under Agents.";
  }
  if (httpStatus === 404) {
    return claude
      ? "Claude has no routine at this address. Check that the routine still exists and that its API trigger is on."
      : "Nothing answered at this address (404). Check it under Agents.";
  }
  if (httpStatus === 429) {
    return `${who} refused the run because a usage limit was reached. Wait for the limit to reset or raise it in your plan.`;
  }
  if (claude && httpStatus === 400) {
    return `Claude did not accept the request. The routine trigger is a beta feature and may have changed. Its answer: ${said}`;
  }
  if (httpStatus >= 500) return `${who} had an error of its own (HTTP ${httpStatus}). Try again later.`;
  return `${who} answered HTTP ${httpStatus}: ${said}`;
}
