/** Shape sent on xAI Realtime `function_call_output`. Read payloads are capped in `message` only. */
export type RealtimeFunctionCallOutput = { ok: boolean; message: string };

export function gooseToolResultFromRemote(remote: {
  ok: boolean;
  message: string;
  data?: unknown;
  result?: Record<string, unknown>;
}): RealtimeFunctionCallOutput {
  return { ok: remote.ok, message: remote.message };
}