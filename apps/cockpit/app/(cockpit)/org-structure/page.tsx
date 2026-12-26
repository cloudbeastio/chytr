import { redirect } from "next/navigation";

export default async function OrgStructureRedirect({
  searchParams,
}: {
  searchParams: Promise<{ open?: string }>;
}) {
  const sp = await searchParams;
  const qs = sp.open ? `?open=${encodeURIComponent(sp.open)}` : "";
  redirect(`/desks${qs}`);
}
