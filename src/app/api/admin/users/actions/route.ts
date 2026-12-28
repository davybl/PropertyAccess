import { authorizeServerRole, isUuid } from "@/lib/server-authorization";
import { writeAdminAuditLog } from "@/lib/admin-audit";

type UserAction = "suspend" | "unsuspend" | "reset_device_cap" | "extend_pass";

export async function POST(request: Request) {
  let body: {
    userId?: unknown;
    action?: unknown;
    reason?: unknown;
    days?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON request." }, { status: 400 });
  }
  const actions: UserAction[] = ["suspend", "unsuspend", "reset_device_cap", "extend_pass"];
  if (
    !body ||
    typeof body !== "object" ||
    !isUuid(body.userId) ||
    typeof body.action !== "string" ||
    !actions.includes(body.action as UserAction) ||
    (body.reason !== undefined && typeof body.reason !== "string") ||
    (body.action === "extend_pass" &&
      (!Number.isInteger(body.days) || Number(body.days) < 1 || Number(body.days) > 365))
  ) {
    return Response.json({ ok: false, error: "Invalid user support action." }, { status: 400 });
  }

  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;
  const { data: profile, error: profileError } = await authorization.admin
    .from("profiles")
    .select("id, full_name, is_suspended, strikes, suspension_reason")
    .eq("id", body.userId)
    .maybeSingle();
  if (profileError || !profile) {
    return Response.json({ ok: false, error: profileError?.message || "User not found." }, { status: profileError ? 500 : 404 });
  }

  let oldValue: unknown = profile;
  let newValue: unknown;
  let entityType = "profile";
  const action = body.action as UserAction;

  if (body.action === "suspend" || body.action === "unsuspend") {
    const update = {
      is_suspended: body.action === "suspend",
      suspension_reason:
        body.action === "suspend" && typeof body.reason === "string"
          ? body.reason.trim().slice(0, 500) || null
          : null,
    };
    const { data, error } = await authorization.admin
      .from("profiles")
      .update(update)
      .eq("id", profile.id)
      .select("id, is_suspended, suspension_reason")
      .single();
    if (error || !data) {
      return Response.json({ ok: false, error: error?.message || "User status could not be updated." }, { status: 500 });
    }
    newValue = data;
  } else if (body.action === "reset_device_cap") {
    const { data: devices, error: deviceReadError } = await authorization.admin
      .from("user_devices")
      .select("id")
      .eq("user_id", profile.id);
    if (deviceReadError) {
      return Response.json({ ok: false, error: deviceReadError.message }, { status: 500 });
    }
    const { error } = await authorization.admin
      .from("user_devices")
      .delete()
      .eq("user_id", profile.id);
    if (error) {
      return Response.json({ ok: false, error: error.message }, { status: 500 });
    }
    oldValue = { device_count: devices?.length ?? 0 };
    newValue = { device_count: 0 };
    entityType = "user_devices";
  } else {
    const { data: pass, error: passError } = await authorization.admin
      .from("category_passes")
      .select("id, user_id, category, expires_at")
      .eq("user_id", profile.id)
      .gt("expires_at", new Date().toISOString())
      .order("expires_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (passError || !pass) {
      return Response.json({ ok: false, error: passError?.message || "No active pass was found." }, { status: passError ? 500 : 404 });
    }
    const expiresAt = new Date(
      Math.max(Date.parse(pass.expires_at), Date.now()) + Number(body.days) * 24 * 60 * 60 * 1000
    ).toISOString();
    const { data, error } = await authorization.admin
      .from("category_passes")
      .update({ expires_at: expiresAt })
      .eq("id", pass.id)
      .select("id, user_id, category, expires_at")
      .single();
    if (error || !data) {
      return Response.json({ ok: false, error: error?.message || "Pass could not be extended." }, { status: 500 });
    }
    oldValue = pass;
    newValue = data;
    entityType = "category_pass";
  }

  const auditError = await writeAdminAuditLog(authorization.admin, {
    actorId: authorization.user.id,
    action: `user_${action}`,
    entityType,
    entityId: profile.id,
    oldValue,
    newValue,
    reason: typeof body.reason === "string" ? body.reason.trim() : null,
  });
  if (auditError) {
    return Response.json({ ok: false, error: "Support action completed, but audit logging failed." }, { status: 500 });
  }
  return Response.json({ ok: true, result: newValue });
}
