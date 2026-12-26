"use client";

import {
  actorStamp,
  describeFieldUpdate,
  entryActor,
  fieldUpdatesOf,
} from "@/lib/actorLabel";
import { useRuntimeNames } from "@/components/useRuntimeNames";
import { TbFold } from "@/components/TbFold";

/**
 * T####### — the task's update history (tasks.metadata.field_updates: task_update edits and
 * status moves), newest first. Every entry shows WHO next to WHEN:
 * "Reviewer (CPO) · Nov 11, 7:19 PM PT", or "the operator (no runtime) · …" when no runtime was declared.
 */
export function TaskUpdates({
  metadata,
  runtimes: seed,
  limit = 20,
}: {
  metadata: Record<string, unknown> | null | undefined;
  /** Runtime list the parent already holds; seeds the name map until the full list loads. */
  runtimes?: ReadonlyArray<{ id: string; name: string }>;
  limit?: number;
}) {
  const runtimes = useRuntimeNames(seed);
  const entries = fieldUpdatesOf(metadata).slice(0, limit);
  return (
    <TbFold title="Updates" defaultOpen={false}>
      {entries.length === 0 ? (
        <p className="tb-hint">No recorded updates yet.</p>
      ) : (
        <ul className="tb-comment-list" data-testid="task-updates">
          {entries.map((e, i) => {
            const who = entryActor(e, runtimes);
            return (
              <li key={`${e.at ?? "?"}-${i}`} className="tb-comment">
                <div className="tb-comment-meta">
                  <span className="tb-comment-actor" data-testid="update-actor">
                    {actorStamp({ ...who, at: e.at ?? null, runtimes })}
                  </span>
                  {e.via ? <span className="tb-hint"> · via {e.via}</span> : null}
                </div>
                <p className="tb-desc">{describeFieldUpdate(e)}</p>
              </li>
            );
          })}
        </ul>
      )}
    </TbFold>
  );
}
