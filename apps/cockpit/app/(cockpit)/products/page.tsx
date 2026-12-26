import { redirect } from "next/navigation";
import { ProductsBoard } from "@/components/ProductsBoard";
import { createClient } from "@/lib/supabase/server";

export default async function ProductsPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect("/login");

  return <ProductsBoard />;
}
