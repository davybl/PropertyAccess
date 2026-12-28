import { authorizeServerRole, isUuid } from "@/lib/server-authorization";
import { writeAdminAuditLog } from "@/lib/admin-audit";

export async function POST(request: Request) {
  let value: unknown;
  try {
    value = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON request." }, { status: 400 });
  }

  if (
    !value ||
    typeof value !== "object" ||
    !isUuid((value as Record<string, unknown>).managerId) ||
    !["approved", "rejected"].includes(
      String((value as Record<string, unknown>).decision)
    )
  ) {
    return Response.json({ ok: false, error: "Invalid KYC decision." }, { status: 400 });
  }

  const body = value as { managerId: string; decision: "approved" | "rejected" };
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;

  const { data: manager, error: managerError } = await authorization.admin
    .from("profiles")
    .select("id, role, kyc_status, kyc_notes")
    .eq("id", body.managerId)
    .maybeSingle();

  if (managerError) {
    return Response.json({ ok: false, error: managerError.message }, { status: 500 });
  }
  if (!manager || manager.role !== "manager") {
    return Response.json({ ok: false, error: "Manager account not found." }, { status: 404 });
  }

  const { data: updated, error: updateError } = await authorization.admin
    .from("profiles")
    .update({
      kyc_status: body.decision,
      kyc_notes:
        body.decision === "rejected"
          ? "Document could not be verified. Upload a clearer ID and ownership proof."
          : null,
    })
    .eq("id", body.managerId)
    .select("id")
    .maybeSingle();

  if (updateError || !updated) {
    return Response.json(
      { ok: false, error: updateError?.message || "KYC decision could not be saved." },
      { status: 500 }
    );
  }

  const auditError = await writeAdminAuditLog(authorization.admin, {
    actorId: authorization.user.id,
    action: `kyc_${body.decision}`,
    entityType: "profile",
    entityId: body.managerId,
    oldValue: { kyc_status: manager.kyc_status, kyc_notes: manager.kyc_notes },
    newValue: {
      kyc_status: body.decision,
      kyc_notes:
        body.decision === "rejected"
          ? "Document could not be verified. Upload a clearer ID and ownership proof."
          : null,
    },
  });
  if (auditError) {
    return Response.json(
      { ok: false, error: "KYC decision was saved, but audit logging failed." },
      { status: 500 }
    );
  }

  const { error: notificationError } = await authorization.admin
    .from("notifications")
    .upsert(
      {
        user_id: body.managerId,
        type: "kyc_status",
        title:
          body.decision === "approved"
            ? "Manager verification approved"
            : "KYC update required",
        message:
          body.decision === "approved"
            ? "Your manager account has been verified."
            : "Your KYC submission needs attention. Review your manager verification details.",
        action_url: body.decision === "approved" ? "/manager" : "/manager/kyc",
        reference_id: body.managerId,
        event_key: body.decision,
      },
      {
        onConflict: "user_id,type,reference_id,event_key",
        ignoreDuplicates: true,
      }
    );

  if (notificationError) {
    return Response.json(
      {
        ok: false,
        error: `KYC decision saved, but notification failed: ${notificationError.message}`,
      },
      { status: 500 }
    );
  }

  return Response.json({ ok: true });
}
