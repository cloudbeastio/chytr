import { CursorCloudSession } from "@/components/CursorCloudSession";

export default async function CursorCloudSessionPage({
  params,
}: {
  params: Promise<{ id: string; sessionId: string }>;
}) {
  const { id, sessionId } = await params;
  return <CursorCloudSession runtimeId={id} sessionId={sessionId} />;
}
