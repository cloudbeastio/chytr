import { PermissionSetsSettings } from "@/components/settings/PermissionSetsSettings";
import { UserGrantsSettings } from "@/components/settings/UserGrantsSettings";

export default function PermissionSetsPage() {
  return (
    <>
      <PermissionSetsSettings />
      <UserGrantsSettings />
    </>
  );
}
