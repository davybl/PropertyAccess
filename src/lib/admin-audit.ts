import type { createAdminClient } from "@/lib/supabase/admin";

type AdminClient = ReturnType<typeof createAdminClient>;

interface AdminAuditEntry {
  actorId: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  reason?: string | null;
}

export async function writeAdminAuditLog(
  admin: AdminClient,
  entry: AdminAuditEntry
) {
  const { error } = await admin.from("admin_audit_logs").insert({
    actor_id: entry.actorId,
    action: entry.action,
    entity_type: entry.entityType,
    entity_id: entry.entityId ?? null,
    old_value: entry.oldValue ?? null,
    new_value: entry.newValue ?? null,
    reason: entry.reason ?? null,
  });

  if (error) {
    console.error("CRITICAL: Admin action could not be written to the audit log.", {
      ...entry,
      error: error.message,
    });
    return error;
  }

  return null;
}
