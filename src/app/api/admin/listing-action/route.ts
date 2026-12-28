import { authorizeServerRole, isUuid } from "@/lib/server-authorization";
import { writeAdminAuditLog } from "@/lib/admin-audit";

type ListingAction = "toggle_featured" | "toggle_3d" | "toggle_status";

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
    !isUuid((value as Record<string, unknown>).listingId) ||
    !["toggle_featured", "toggle_3d", "toggle_status"].includes(
      String((value as Record<string, unknown>).action)
    )
  ) {
    return Response.json({ ok: false, error: "Invalid listing action." }, { status: 400 });
  }

  const body = value as { listingId: string; action: ListingAction };
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;

  const { data: listing, error: listingError } = await authorization.admin
    .from("listings")
    .select("id, status, is_featured, has_3d_tour")
    .eq("id", body.listingId)
    .maybeSingle();

  if (listingError) {
    return Response.json({ ok: false, error: listingError.message }, { status: 500 });
  }
  if (!listing) {
    return Response.json({ ok: false, error: "Listing not found." }, { status: 404 });
  }

  const update =
    body.action === "toggle_featured"
      ? { is_featured: !listing.is_featured }
      : body.action === "toggle_3d"
        ? { has_3d_tour: !listing.has_3d_tour }
        : { status: listing.status === "active" ? "paused" : "active" };

  const { data: updated, error: updateError } = await authorization.admin
    .from("listings")
    .update(update)
    .eq("id", listing.id)
    .select("id, status, is_featured, has_3d_tour")
    .maybeSingle();

  if (updateError || !updated) {
    return Response.json(
      { ok: false, error: updateError?.message || "Listing update failed." },
      { status: 500 }
    );
  }

  const auditError = await writeAdminAuditLog(authorization.admin, {
    actorId: authorization.user.id,
    action: body.action,
    entityType: "listing",
    entityId: listing.id,
    oldValue: {
      status: listing.status,
      is_featured: listing.is_featured,
      has_3d_tour: listing.has_3d_tour,
    },
    newValue: updated,
  });
  if (auditError) {
    return Response.json(
      { ok: false, error: "Listing was updated, but audit logging failed." },
      { status: 500 }
    );
  }

  return Response.json({ ok: true, listing: updated });
}
