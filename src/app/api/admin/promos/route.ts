import { authorizeServerRole, isUuid } from "@/lib/server-authorization";
import { writeAdminAuditLog } from "@/lib/admin-audit";

const DISCOUNT_TYPES = ["percent_off", "fixed_kes_off", "free_item", "bonus_reveal_credits"];
const APPLIES_TO = ["category_pass", "featured_boost", "vendor_order", "auction_fee", "all"];
const CATEGORIES = ["rent", "buy", "land", "auction"];

function validPromo(value: Record<string, unknown>) {
  return (
    typeof value.code === "string" &&
    /^[A-Z0-9_-]{3,40}$/.test(value.code.toUpperCase()) &&
    typeof value.discount_type === "string" &&
    DISCOUNT_TYPES.includes(value.discount_type) &&
    typeof value.discount_value === "number" &&
    Number.isFinite(value.discount_value) &&
    value.discount_value >= 0 &&
    value.discount_value <= 2_147_483_647 &&
    (value.discount_type !== "percent_off" || value.discount_value <= 100) &&
    (value.discount_type !== "bonus_reveal_credits" ||
      Number.isInteger(value.discount_value)) &&
    typeof value.applies_to === "string" &&
    APPLIES_TO.includes(value.applies_to) &&
    (value.target_category === null ||
      value.target_category === undefined ||
      (typeof value.target_category === "string" &&
        CATEGORIES.includes(value.target_category))) &&
    (value.target_user_id === null ||
      value.target_user_id === undefined ||
      isUuid(value.target_user_id)) &&
    Number.isInteger(value.min_amount_kes) &&
    Number(value.min_amount_kes) >= 0 &&
    (value.max_total_uses === null ||
      value.max_total_uses === undefined ||
      (Number.isInteger(value.max_total_uses) && Number(value.max_total_uses) > 0)) &&
    Number.isInteger(value.max_uses_per_user) &&
    Number(value.max_uses_per_user) > 0 &&
    typeof value.first_time_only === "boolean" &&
    typeof value.starts_at === "string" &&
    Number.isFinite(Date.parse(value.starts_at)) &&
    (value.expires_at === null ||
      value.expires_at === undefined ||
      (typeof value.expires_at === "string" &&
        Number.isFinite(Date.parse(value.expires_at)) &&
        Date.parse(value.expires_at) > Date.parse(value.starts_at)))
  );
}

export async function GET() {
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;
  const { data, error } = await authorization.admin
    .from("promo_codes")
    .select("*, promo_redemptions(discount_amount_kes)")
    .order("created_at", { ascending: false });
  if (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }

  const promos = (data ?? []).map((promo) => {
    const redemptions = promo.promo_redemptions ?? [];
    return {
      ...promo,
      redemption_count: redemptions.length,
      total_discount_kes: redemptions.reduce(
        (total: number, redemption: { discount_amount_kes: number }) =>
          total + Number(redemption.discount_amount_kes),
        0
      ),
      promo_redemptions: undefined,
    };
  });
  return Response.json({ ok: true, promos });
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON request." }, { status: 400 });
  }
  if (
    !body ||
    typeof body !== "object" ||
    !validPromo(body) ||
    (body.reason !== undefined && typeof body.reason !== "string")
  ) {
    return Response.json({ ok: false, error: "Invalid promo code." }, { status: 400 });
  }

  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;
  const insert = {
    code: String(body.code).toUpperCase(),
    discount_type: body.discount_type,
    discount_value: body.discount_value,
    applies_to: body.applies_to,
    target_category: body.target_category ?? null,
    target_user_id: body.target_user_id ?? null,
    min_amount_kes: body.min_amount_kes,
    max_total_uses: body.max_total_uses ?? null,
    max_uses_per_user: body.max_uses_per_user,
    first_time_only: body.first_time_only,
    starts_at: body.starts_at,
    expires_at: body.expires_at ?? null,
    is_active: body.is_active !== false,
    created_by: authorization.user.id,
  };
  const { data, error } = await authorization.admin
    .from("promo_codes")
    .insert(insert)
    .select("*")
    .single();
  if (error || !data) {
    return Response.json({ ok: false, error: error?.message || "Promo code could not be created." }, { status: 500 });
  }
  const auditError = await writeAdminAuditLog(authorization.admin, {
    actorId: authorization.user.id,
    action: "promo_created",
    entityType: "promo_code",
    entityId: data.id,
    newValue: data,
    reason: typeof body.reason === "string" ? body.reason : null,
  });
  if (auditError) {
    return Response.json({ ok: false, error: "Promo code was created, but audit logging failed." }, { status: 500 });
  }
  return Response.json({ ok: true, promo: data });
}

export async function PATCH(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON request." }, { status: 400 });
  }
  if (
    !body ||
    typeof body !== "object" ||
    !isUuid(body.id) ||
    (body.is_active !== undefined && typeof body.is_active !== "boolean")
  ) {
    return Response.json({ ok: false, error: "A valid promo ID is required." }, { status: 400 });
  }
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;
  const { data: oldPromo, error: readError } = await authorization.admin
    .from("promo_codes")
    .select("*")
    .eq("id", body.id)
    .maybeSingle();
  if (readError || !oldPromo) {
    return Response.json({ ok: false, error: readError?.message || "Promo code not found." }, { status: readError ? 500 : 404 });
  }
  const update = {
    code: body.code !== undefined ? String(body.code).toUpperCase() : oldPromo.code,
    discount_type: body.discount_type ?? oldPromo.discount_type,
    discount_value: body.discount_value ?? oldPromo.discount_value,
    applies_to: body.applies_to ?? oldPromo.applies_to,
    target_category: body.target_category === undefined ? oldPromo.target_category : body.target_category,
    target_user_id: body.target_user_id === undefined ? oldPromo.target_user_id : body.target_user_id,
    min_amount_kes: body.min_amount_kes ?? oldPromo.min_amount_kes,
    max_total_uses: body.max_total_uses === undefined ? oldPromo.max_total_uses : body.max_total_uses,
    max_uses_per_user: body.max_uses_per_user ?? oldPromo.max_uses_per_user,
    first_time_only: body.first_time_only ?? oldPromo.first_time_only,
    starts_at: body.starts_at ?? oldPromo.starts_at,
    expires_at: body.expires_at === undefined ? oldPromo.expires_at : body.expires_at,
    is_active: body.is_active ?? oldPromo.is_active,
  };
  if (
    !validPromo(update) ||
    (body.reason !== undefined && typeof body.reason !== "string")
  ) {
    return Response.json({ ok: false, error: "Invalid promo update." }, { status: 400 });
  }

  const { data, error } = await authorization.admin
    .from("promo_codes")
    .update(update)
    .eq("id", body.id)
    .select("*")
    .single();
  if (error || !data) {
    return Response.json({ ok: false, error: error?.message || "Promo code could not be updated." }, { status: 500 });
  }
  const auditError = await writeAdminAuditLog(authorization.admin, {
    actorId: authorization.user.id,
    action:
      body.is_active === undefined
        ? "promo_updated"
        : body.is_active
          ? "promo_resumed"
          : "promo_paused",
    entityType: "promo_code",
    entityId: data.id,
    oldValue: oldPromo,
    newValue: data,
    reason: typeof body.reason === "string" ? body.reason : null,
  });
  if (auditError) {
    return Response.json({ ok: false, error: "Promo was updated, but audit logging failed." }, { status: 500 });
  }
  return Response.json({ ok: true, promo: data });
}
