import { redirect } from "next/navigation";
import { DecisionGraphEditor } from "@/components/ops/DecisionGraphEditor";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Decision graph" };

/** One decision-graph flow: Trigger → Decide → Gate → Act (T#######). */
export default async function DecisionGraphPage({
  params,
}: {
  params: Promise<{ flowKey: string }>;
}) {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  const { flowKey } = await params;
  return <DecisionGraphEditor flowKey={flowKey} />;
}
