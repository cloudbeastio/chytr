import { Suspense } from "react";
import { GoalsBoard } from "@/components/GoalsBoard";

export default function GoalsPage() {
  return (
    <Suspense fallback={null}>
      <GoalsBoard />
    </Suspense>
  );
}
