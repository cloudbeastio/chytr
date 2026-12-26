import { Suspense } from "react";
import {
  ApprovalsWorkspace,
  type ApprovalsView,
} from "@/components/ApprovalsWorkspace";

export const metadata = { title: "Approvals" };

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  const sp = await searchParams;
  // T#######: the queue (old "list") is the default; `?view=deck` opens Focus.
  const initialView: ApprovalsView = sp.view === "deck" ? "deck" : "list";

  return (
    <Suspense fallback={<div className="empty">Loading approvals…</div>}>
      <ApprovalsWorkspace initialView={initialView} />
    </Suspense>
  );
}
