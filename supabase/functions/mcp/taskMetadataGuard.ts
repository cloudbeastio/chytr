// Only Cockpit writes these keys; they record that a person approved a task's start.
export const RESERVED_TASK_METADATA_KEYS: readonly string[] = ["promotion", "dependency_park", "start_authority_park"];

export function reservedTaskMetadataKeys(patch: unknown): string[] {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
    return [];
  }
  return RESERVED_TASK_METADATA_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(patch, key));
}
