import { DeliverablesHealthTile } from "@/components/ops/DeliverablesHealthTile";
import { HealthPanel } from "@/components/ops/HealthPanel";
import { JobLivenessPanel } from "@/components/ops/JobLivenessPanel";
import { MasterTickTile } from "@/components/ops/MasterTickTile";
import { MessagingHealthTile } from "@/components/ops/MessagingHealthTile";
import { PermissionsHealthTile } from "@/components/ops/PermissionsHealthTile";

export default function HealthPage() {
  return (
    <>
      <HealthPanel />
      <JobLivenessPanel />
      <MasterTickTile />
      <DeliverablesHealthTile />
      <PermissionsHealthTile />
      <MessagingHealthTile />
    </>
  );
}
