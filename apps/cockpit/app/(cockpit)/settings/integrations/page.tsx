import { Suspense } from "react";
import { IntegrationsPage } from "@/components/settings/integrations/IntegrationsPage";

export default function IntegrationsSettingsPage() {
  return (
    <Suspense fallback={<div className="empty">Loading…</div>}>
      <IntegrationsPage />
    </Suspense>
  );
}
