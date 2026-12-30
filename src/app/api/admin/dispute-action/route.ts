import { authorizeServerRole, isUuid } from "@/lib/server-authorization";
import { writeAdminAuditLog } from "@/lib/admin-audit";

type DisputeAction = "restore_pass" | "dismiss";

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
    !isUuid((value as Record<string, unknown>).revealId) ||
    !["restore_pass", "dismiss"].includes(
      String((value as Record<string, unknown>).action)
    )
  ) {
    return Response.json({ ok: false, error: "Invalid dispute action." }, { status: 400 });
  }

  const body = value as { revealId: string; action: DisputeAction };
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;

  const { data: reveal, error: revealError } = await authorization.admin
    .from("contact_reveals")
    .select("id, user_id, listing_id, viewing_status")
    .eq("id", body.revealId)
    .maybeSingle();

  if (revealError) {
    return Response.json({ ok: false, error: revealError.message }, { status: 500 });
  }
  if (!reveal) {
    return Response.json({ ok: false, error: "Dispute not found." }, { status: 404 });
  }

  if (body.action === "dismiss") {
    if (reveal.viewing_status !== "disputed") {
      return Response.json({ ok: false, error: "Open dispute not found." }, { status: 409 });
    }

    const { error: updateError } = await authorization.admin
      .from("contact_reveals")
      .update({ viewing_status: "resolved" })
      .eq("id", reveal.id)
      .eq("viewing_status", "disputed");

    if (updateError) {
      return Response.json({ ok: false, error: updateError.message }, { status: 500 });
    }

    const auditError = await writeAdminAuditLog(authorization.admin, {
      actorId: authorization.user.id,
      action: "dispute_dismissed",
      entityType: "contact_reveal",
      entityId: reveal.id,
      oldValue: { viewing_status: reveal.viewing_status },
      newValue: { viewing_status: "resolved" },
    });
    if (auditError) {
      return Response.json(
        { ok: false, error: "Dispute was dismissed, but audit logging failed." },
        { status: 500 }
      );
    }

    return Response.json({ ok: true, outcome: "dismissed" });
  }

  let restoration: unknown = null;
  if (reveal.viewing_status === "disputed") {
    const { data, error: restoreError } = await authorization.admin.rpc(
      "restore_dispute_pass",
      { p_reveal_id: reveal.id }
    );

    if (restoreError || data?.outcome !== "restored") {
      console.error("Dispute pass restoration failed.", {
        revealId: reveal.id,
        error: restoreError?.message || `Unexpected RPC outcome: ${data?.outcome || "none"}`,
      });
      return Response.json(
        {
          ok: false,
          error:
            restoreError?.message ||
            "The dispute was already resolved or its pass could not be restored.",
        },
        { status: restoreError ? 500 : 409 }
      );
    }
    restoration = data;
  } else if (reveal.viewing_status !== "pass_extended") {
    return Response.json({ ok: false, error: "Open dispute not found." }, { status: 409 });
  }

  if (reveal.listing_id) {
    const { data: listing, error: listingError } = await authorization.admin
      .from("listings")
      .select("id, status")
      .eq("id", reveal.listing_id)
      .maybeSingle();
    if (listingError || !listing) {
      console.error("Could not load disputed listing for pause.", {
        revealId: reveal.id,
        listingId: reveal.listing_id,
        error: listingError?.message || "Listing not found.",
      });
      return Response.json(
        { ok: false, error: listingError?.message || "Disputed listing not found." },
        { status: listingError ? 500 : 404 }
      );
    }

    if (listing.status !== "paused") {
      const { error: pauseError } = await authorization.admin
        .from("listings")
        .update({ status: "paused", updated_at: new Date().toISOString() })
        .eq("id", listing.id);
      if (pauseError) {
        console.error("Pass was restored but disputed listing could not be paused.", {
          revealId: reveal.id,
          listingId: listing.id,
          error: pauseError.message,
        });
        return Response.json(
          { ok: false, error: "Pass was restored, but the disputed listing could not be paused." },
          { status: 500 }
        );
      }

      const listingAuditError = await writeAdminAuditLog(authorization.admin, {
        actorId: authorization.user.id,
        action: "dispute_listing_paused",
        entityType: "listing",
        entityId: listing.id,
        oldValue: { status: listing.status },
        newValue: { status: "paused", revealId: reveal.id },
        reason: "Listing paused after approving a 24-hour dispute.",
      });
      if (listingAuditError) {
        return Response.json(
          { ok: false, error: "Listing was paused, but audit logging failed." },
          { status: 500 }
        );
      }
    }
  }

  const auditError = await writeAdminAuditLog(authorization.admin, {
    actorId: authorization.user.id,
    action: "dispute_pass_extended",
    entityType: "contact_reveal",
    entityId: reveal.id,
    oldValue: { viewing_status: reveal.viewing_status },
    newValue: restoration ?? { viewing_status: "pass_extended" },
    reason: "Business Till does not support automated B2C refunds or reversals.",
  });
  if (auditError) {
    return Response.json(
      { ok: false, error: "Pass was extended, but audit logging failed." },
      { status: 500 }
    );
  }

  const { error: notificationError } = await authorization.admin
    .from("notifications")
    .upsert(
      {
        user_id: reveal.user_id,
        type: "dispute_credit",
        title: "Your pass was extended",
        message:
          "Your report was approved. We paused the listing and extended your category pass by 24 hours.",
        action_url: "/my-unlocks",
        reference_id: reveal.id,
        event_key: "pass_extended_24h",
      },
      {
        onConflict: "user_id,type,reference_id,event_key",
        ignoreDuplicates: true,
      }
    );

  if (notificationError) {
    console.error("Pass was extended but tenant notification failed.", {
      revealId: reveal.id,
      userId: reveal.user_id,
      error: notificationError.message,
    });
    return Response.json(
      {
        ok: false,
        error: `Pass extended, but tenant notification failed: ${notificationError.message}`,
      },
      { status: 500 }
    );
  }

  return Response.json({ ok: true, outcome: "restored" });
}
