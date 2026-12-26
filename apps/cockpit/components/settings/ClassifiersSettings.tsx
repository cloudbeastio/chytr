import { ClassifiersPanel } from "@/components/ops/ClassifiersPanel";
import { ClassifiersEditor } from "@/components/settings/ClassifiersEditor";

export function ClassifiersSettings() {
  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Classifiers</h1>
          <p>
            Named classification flows and their pinned, content-hashed
            question sets — closed answer spaces only (choice / score /
            bool-equivalent). <code className="mono">decide(flow_id, state)</code>{" "}
            returns typed answers + confidence + a gate recommendation; no
            free-text parsing at the act layer.
          </p>
        </div>
      </div>

      <ClassifiersEditor />
      <ClassifiersPanel />
    </>
  );
}
