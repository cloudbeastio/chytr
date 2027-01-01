/**
 * T#######: the time zone due days are read in. An install uses the zone of its
 * schedules (Agents screen); our own database uses US Pacific. The rule lives in
 * public.cockpit_time_zone(), which the MCP task tools read too.
 */
export const DEFAULT_TIME_ZONE = "America/Los_Angeles";

type RpcClient = {
  rpc: (fn: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

/** Never throws: a page still renders, in the default zone, when the read fails. */
export async function loadCockpitTimeZone(sb: RpcClient): Promise<string> {
  try {
    const { data, error } = await sb.rpc("cockpit_time_zone");
    if (error || typeof data !== "string" || !data) {
      console.error("cockpit_time_zone:", error?.message ?? "empty answer");
      return DEFAULT_TIME_ZONE;
    }
    new Intl.DateTimeFormat("en-US", { timeZone: data }); // throws on a zone this runtime does not know
    return data;
  } catch (e) {
    console.error("cockpit_time_zone:", e);
    return DEFAULT_TIME_ZONE;
  }
}
