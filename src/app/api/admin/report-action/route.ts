import { authorizeServerRole, isUuid } from "@/lib/server-authorization";
import { writeAdminAuditLog } from "@/lib/admin-audit";

type ReportAction = "review" | "dismiss" | "archive";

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
    !isUuid((value as Record<string, unknown>).reportId) ||
    !["review", "dismiss", "archive"].includes(
      String((value as Record<string, unknown>).action)
    )
  ) {
    return Response.json({ ok: false, error: "Invalid report action." }, { status: 400 });
  }

  const body = value as { reportId: string; action: ReportAction };
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;

  const { data: report, error: reportError } = await authorization.admin
    .from("listing_reports")
    .select("id, listing_id, status")
    .eq("id", body.reportId)
    .maybeSingle();

  if (reportError) {
    return Response.json({ ok: false, error: reportError.message }, { status: 500 });
  }
  if (!report || report.status !== "open") {
    return Response.json({ ok: false, error: "Open listing report not found." }, { status: 404 });
  }

  if (body.action === "archive") {
    const { data: listing, error: listingReadError } = await authorization.admin
      .from("listings")
      .select("id, status")
      .eq("id", report.listing_id)
      .maybeSingle();
    if (listingReadError || !listing) {
      return Response.json(
        { ok: false, error: listingReadError?.message || "Listing not found." },
        { status: listingReadError ? 500 : 404 }
      );
    }

    const { data: archived, error: listingError } = await authorization.admin
      .from("listings")
      .update({ status: "archived" })
      .eq("id", report.listing_id)
      .select("id")
      .maybeSingle();

    if (listingError || !archived) {
      return Response.json(
        { ok: false, error: listingError?.message || "Listing could not be archived." },
        { status: 500 }
      );
    }

    const auditError = await writeAdminAuditLog(authorization.admin, {
      actorId: authorization.user.id,
      action: "listing_archived_from_report",
      entityType: "listing",
      entityId: report.listing_id,
      oldValue: { status: listing.status },
      newValue: { status: "archived" },
    });
    if (auditError) {
      return Response.json(
        { ok: false, error: "Listing was archived, but audit logging failed." },
        { status: 500 }
      );
    }
  }

  const nextStatus =
    body.action === "review"
      ? "reviewed"
      : body.action === "dismiss"
        ? "dismissed"
        : "archived";
  const { data: updated, error: updateError } = await authorization.admin
    .from("listing_reports")
    .update({ status: nextStatus, reviewed_at: new Date().toISOString() })
    .eq("id", report.id)
    .select("id")
    .maybeSingle();

  if (updateError || !updated) {
    return Response.json(
      {
        ok: false,
        error:
          updateError?.message ||
          (body.action === "archive"
            ? "Listing was archived, but its report status could not be updated."
            : "Listing report update failed."),
      },
      { status: 500 }
    );
  }

  const auditError = await writeAdminAuditLog(authorization.admin, {
    actorId: authorization.user.id,
    action: `listing_report_${body.action}`,
    entityType: "listing_report",
    entityId: report.id,
    oldValue: { status: report.status, listing_id: report.listing_id },
    newValue: {
      status: nextStatus,
      listing_status: body.action === "archive" ? "archived" : undefined,
    },
  });
  if (auditError) {
    return Response.json(
      { ok: false, error: "Report action was saved, but audit logging failed." },
      { status: 500 }
    );
  }

  return Response.json({ ok: true });
}
