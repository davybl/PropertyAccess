import { authorizeServerRole, isUuid } from "@/lib/server-authorization";
import { writeAdminAuditLog } from "@/lib/admin-audit";

const CAPTURE_STATES = ["requested", "scheduled", "shot", "published"];

export async function GET() {
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;
  const { data, error } = await authorization.admin
    .from("listings")
    .select("id, title, category, county, neighborhood, concierge_window, capture_status, manager_id")
    .neq("capture_status", "not_requested")
    .order("created_at", { ascending: false });
  if (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
  return Response.json({ ok: true, captures: data ?? [] });
}

export async function PATCH(request: Request) {
  let body: { listingId?: unknown; status?: unknown; reason?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON request." }, { status: 400 });
  }
  if (
    !body ||
    !isUuid(body.listingId) ||
    typeof body.status !== "string" ||
    !CAPTURE_STATES.includes(body.status) ||
    (body.reason !== undefined && typeof body.reason !== "string")
  ) {
    return Response.json({ ok: false, error: "Invalid capture status update." }, { status: 400 });
  }
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;
  const { data: oldListing, error: readError } = await authorization.admin
    .from("listings")
    .select("id, capture_status")
    .eq("id", body.listingId)
    .maybeSingle();
  if (readError || !oldListing) {
    return Response.json({ ok: false, error: readError?.message || "Capture request not found." }, { status: readError ? 500 : 404 });
  }
  const expectedNext = CAPTURE_STATES[CAPTURE_STATES.indexOf(oldListing.capture_status) + 1];
  if (body.status !== expectedNext) {
    return Response.json({ ok: false, error: "Capture status must advance one step at a time." }, { status: 409 });
  }
  const { data, error } = await authorization.admin
    .from("listings")
    .update({ capture_status: body.status })
    .eq("id", body.listingId)
    .eq("capture_status", oldListing.capture_status)
    .select("id, title, capture_status")
    .maybeSingle();
  if (error || !data) {
    return Response.json({ ok: false, error: error?.message || "Capture status changed concurrently." }, { status: error ? 500 : 409 });
  }
  const auditError = await writeAdminAuditLog(authorization.admin, {
    actorId: authorization.user.id,
    action: "capture_status_updated",
    entityType: "listing",
    entityId: data.id,
    oldValue: oldListing,
    newValue: data,
    reason: typeof body.reason === "string" ? body.reason.trim() : null,
  });
  if (auditError) {
    return Response.json({ ok: false, error: "Capture status was changed, but audit logging failed." }, { status: 500 });
  }
  return Response.json({ ok: true, capture: data });
}
