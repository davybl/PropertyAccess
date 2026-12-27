import { authorizeServerRole, isUuid } from "@/lib/server-authorization";

type TenantRevealAction = "viewed" | "disputed";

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
    !["viewed", "disputed"].includes(
      String((value as Record<string, unknown>).viewingStatus)
    )
  ) {
    return Response.json({ ok: false, error: "Invalid reveal update." }, { status: 400 });
  }

  const body = value as { revealId: string; viewingStatus: TenantRevealAction };
  const authorization = await authorizeServerRole("tenant");
  if (!authorization.ok) return authorization.response;

  const { data: reveal, error: revealError } = await authorization.admin
    .from("contact_reveals")
    .select("id, user_id, viewing_status, revealed_at")
    .eq("id", body.revealId)
    .eq("user_id", authorization.user.id)
    .maybeSingle();

  if (revealError) {
    return Response.json({ ok: false, error: revealError.message }, { status: 500 });
  }
  if (!reveal) {
    return Response.json({ ok: false, error: "Your reveal was not found." }, { status: 404 });
  }
  if (["disputed", "refund_approved", "pass_extended", "resolved"].includes(reveal.viewing_status)) {
    return Response.json({ ok: false, error: "This reveal has already been resolved." }, { status: 409 });
  }

  if (body.viewingStatus === "disputed") {
    const revealedAt = new Date(reveal.revealed_at).getTime();
    const age = Date.now() - revealedAt;
    if (!Number.isFinite(revealedAt) || age < 0 || age > 24 * 60 * 60 * 1000) {
      return Response.json(
        { ok: false, error: "Disputes must be submitted within 24 hours of the reveal." },
        { status: 409 }
      );
    }
  }

  const { data: updated, error: updateError } = await authorization.admin
    .from("contact_reveals")
    .update({ viewing_status: body.viewingStatus })
    .eq("id", reveal.id)
    .eq("user_id", authorization.user.id)
    .eq("viewing_status", reveal.viewing_status)
    .select("id")
    .maybeSingle();

  if (updateError || !updated) {
    return Response.json(
      { ok: false, error: updateError?.message || "Reveal status changed; refresh and retry." },
      { status: updateError ? 500 : 409 }
    );
  }

  return Response.json({ ok: true });
}
