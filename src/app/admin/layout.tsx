import { Suspense } from "react";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { createClient } from "@/lib/supabase/server";

export default function AdminLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <Suspense fallback={<div className="p-6 text-sm">Checking admin access...</div>}>
      <AdminAuthorizationGate>{children}</AdminAuthorizationGate>
    </Suspense>
  );
}

async function AdminAuthorizationGate({ children }: { children: ReactNode }) {
  await connection();
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) redirect("/login");

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    throw new Error(
      `Admin authorization could not be checked: ${profileError.message}`
    );
  }
  if (profile?.role !== "admin") redirect("/");

  return children;
}
