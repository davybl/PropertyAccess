import type { createAdminClient } from "@/lib/supabase/admin";

type AdminClient = ReturnType<typeof createAdminClient>;

export type ManagerWorkspaceTier = "lite" | "portfolio" | "agency";
export type ManagerWorkspaceStatus = "free" | "active" | "grace" | "expired";

export interface ManagerSubscriptionRow {
  id: string;
  tier: ManagerWorkspaceTier;
  status: "active" | "grace" | "expired";
  max_properties: number | null;
  max_units: number;
  started_at: string;
  expires_at: string;
  grace_ends_at: string;
}

export async function getManagerWorkspaceAccess(
  admin: AdminClient,
  managerId: string
) {
  const { data: subscription, error } = await admin
    .from("manager_subscriptions")
    .select(
      "id, tier, status, max_properties, max_units, started_at, expires_at, grace_ends_at"
    )
    .eq("manager_id", managerId)
    .order("expires_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) return { error, subscription: null, status: null, canWrite: false };
  if (!subscription) {
    return {
      error: null,
      subscription: null,
      status: "free" as const,
      canWrite: false,
    };
  }

  const now = Date.now();
  const expiresAt = Date.parse(subscription.expires_at);
  const graceEndsAt = Date.parse(subscription.grace_ends_at);
  const status: ManagerWorkspaceStatus =
    now < expiresAt ? "active" : now <= graceEndsAt ? "grace" : "expired";

  return {
    error: null,
    subscription: subscription as ManagerSubscriptionRow,
    status,
    canWrite: status === "active",
  };
}

export function managerWriteBlockedMessage(
  status: ManagerWorkspaceStatus
): string {
  if (status === "grace") {
    return "Your subscription is in its 14-day read-only grace period. Renew to make changes.";
  }
  if (status === "expired") {
    return "Your subscription and grace period have ended. Renew to make changes.";
  }
  return "Choose a paid Manager Workspace plan to use these tools.";
}
