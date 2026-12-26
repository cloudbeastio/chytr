"use client";

import { Fragment } from "react";
import type { DecisionPath } from "@/lib/decisionPath";

/**
 * Trigger → decide → gate → act, top to bottom. `data-live="true"` is the
 * recorded run or the latest Test dry-run. The component does not compute the path.
 */
export function DecisionGraphCanvas({ path }: { path: DecisionPath | null }) {
  if (!path) return null;
  const sourceLabel =
    path.source === "test" ? "test path" : path.source === "live" ? "recorded run" : "no run yet";
  const highlighted = path.nodes.some((node) => node.live);

  return (
    <div className="card dg-canvas-card">
      <div className="dg-canvas-head">
        <h3>Path</h3>
        <span className={highlighted ? "chip chip-ok" : "chip"}>{sourceLabel}</span>
        {path.shadow ? <span className="chip">shadow</span> : <span className="chip chip-ok">live</span>}
      </div>
      <ol className="dg-canvas" data-layout="column">
        {path.nodes.map((node, index) => {
          const prev = index > 0 ? path.nodes[index - 1] : null;
          const edgeLive = Boolean(prev?.live && node.live);
          return (
            <Fragment key={node.id}>
              {prev ? (
                <li
                  className={edgeLive ? "dg-edge dg-edge-live" : "dg-edge"}
                  aria-hidden="true"
                  data-from={prev.id}
                  data-to={node.id}
                />
              ) : null}
              <li
                className={node.live ? "dg-node dg-live" : "dg-node"}
                data-live={node.live ? "true" : "false"}
                data-kind={node.kind}
              >
                <span className="chip">{node.kind}</span>
                <strong>{node.label}</strong>
                <p>{node.detail}</p>
              </li>
            </Fragment>
          );
        })}
      </ol>
      <p className="hint">
        Highlight is the path. Test is a dry run: no provider call, no run row, no act.
      </p>
    </div>
  );
}
