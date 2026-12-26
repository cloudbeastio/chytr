/**
 * supabase-js `ai.Session.run` often returns a Float32Array, not a JS Array.
 * PostgREST `rpc` expects a number[] for `extensions.vector` in JSON.
 */
export function toNumberVector384(raw: unknown, dim = 384): number[] {
  const out = Array.isArray(raw) ? (raw as number[]) : Array.from(
    raw as ArrayLike<number>,
  );
  if (out.length !== dim) {
    throw new Error(`embed_dim_mismatch: got ${out.length}, expected ${dim}`);
  }
  return out;
}
