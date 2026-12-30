import { authorizeServerRole, isUuid } from "@/lib/server-authorization";
import { writeAdminAuditLog } from "@/lib/admin-audit";

const RULE_KEYS = new Set([
  "pass_default",
  "pass_rent",
  "pass_buy",
  "pass_land",
  "pass_auction",
  "boost_standard_7d",
  "boost_prime_7d",
  "auction_success_fee",
  "vendor_commission_default",
  "vendor_commission_furniture",
  "vendor_commission_moving",
  "manager_lite_monthly",
  "manager_portfolio_monthly",
  "manager_agency_monthly",
]);
const MANAGER_SUBSCRIPTION_KEYS = new Set([
  "manager_lite_monthly",
  "manager_portfolio_monthly",
  "manager_agency_monthly",
]);

function validRule(value: Record<string, unknown>) {
  return (
    typeof value.rule_key === "string" &&
    RULE_KEYS.has(value.rule_key) &&
    (value.rule_type === "fixed_kes" || value.rule_type === "percentage") &&
    (!MANAGER_SUBSCRIPTION_KEYS.has(String(value.rule_key)) ||
      (value.rule_type === "fixed_kes" && value.duration_days === 30)) &&
    typeof value.value === "number" &&
    Number.isFinite(value.value) &&
    value.value >= 0 &&
    (value.rule_type !== "percentage" || value.value <= 100) &&
    (value.rule_type !== "fixed_kes" || value.value <= 2_147_483_647) &&
    (value.duration_days === null ||
      value.duration_days === undefined ||
      (Number.isInteger(value.duration_days) && Number(value.duration_days) > 0)) &&
    (value.target_partner_id === null ||
      value.target_partner_id === undefined ||
      isUuid(value.target_partner_id)) &&
    typeof value.effective_from === "string" &&
    Number.isFinite(Date.parse(value.effective_from)) &&
    (value.effective_until === null ||
      value.effective_until === undefined ||
      (typeof value.effective_until === "string" &&
        Number.isFinite(Date.parse(value.effective_until)) &&
        Date.parse(value.effective_until) > Date.parse(value.effective_from)))
  );
}

export async function GET() {
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;

  const { data, error } = await authorization.admin
    .from("platform_pricing_rules")
    .select("*")
    .order("rule_key")
    .order("effective_from", { ascending: false });

  if (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
  return Response.json({ ok: true, rules: data ?? [] });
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
    !validRule(body) ||
    (body.is_active !== undefined && typeof body.is_active !== "boolean") ||
    (body.reason !== undefined && typeof body.reason !== "string")
  ) {
    return Response.json({ ok: false, error: "Invalid pricing rule." }, { status: 400 });
  }

  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;
  if (body.target_partner_id) {
    const { data: partner, error: partnerError } = await authorization.admin
      .from("profiles")
      .select("id, role")
      .eq("id", body.target_partner_id)
      .maybeSingle();
    if (partnerError || partner?.role !== "manager") {
      return Response.json(
        { ok: false, error: partnerError?.message || "Partner override must target a manager profile." },
        { status: partnerError ? 500 : 400 }
      );
    }
  }

  const insert = {
    rule_key: body.rule_key,
    rule_type: body.rule_type,
    value: body.value,
    duration_days: body.duration_days ?? null,
    target_partner_id: body.target_partner_id ?? null,
    effective_from: body.effective_from,
    effective_until: body.effective_until ?? null,
    is_active: body.is_active !== false,
    updated_by: authorization.user.id,
  };
  const { data, error } = await authorization.admin
    .from("platform_pricing_rules")
    .insert(insert)
    .select("*")
    .single();

  if (error || !data) {
    return Response.json(
      { ok: false, error: error?.message || "Pricing rule could not be created." },
      { status: 500 }
    );
  }

  const auditError = await writeAdminAuditLog(authorization.admin, {
    actorId: authorization.user.id,
    action: "pricing_rule_created",
    entityType: "platform_pricing_rule",
    entityId: data.id,
    newValue: data,
    reason: typeof body.reason === "string" ? body.reason : null,
  });
  if (auditError) {
    return Response.json(
      { ok: false, error: "Pricing rule was saved, but audit logging failed." },
      { status: 500 }
    );
  }
  return Response.json({ ok: true, rule: data });
}

export async function PATCH(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON request." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || !isUuid(body.id)) {
    return Response.json({ ok: false, error: "A valid pricing rule ID is required." }, { status: 400 });
  }

  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;
  const { data: oldRule, error: readError } = await authorization.admin
    .from("platform_pricing_rules")
    .select("*")
    .eq("id", body.id)
    .maybeSingle();
  if (readError || !oldRule) {
    return Response.json({ ok: false, error: readError?.message || "Pricing rule not found." }, { status: readError ? 500 : 404 });
  }

  const nextRule = { ...oldRule, ...body };
  if (!validRule(nextRule) || (body.is_active !== undefined && typeof body.is_active !== "boolean")) {
    return Response.json({ ok: false, error: "Invalid pricing rule update." }, { status: 400 });
  }
  if (nextRule.target_partner_id) {
    const { data: partner, error: partnerError } = await authorization.admin
      .from("profiles")
      .select("id, role")
      .eq("id", nextRule.target_partner_id)
      .maybeSingle();
    if (partnerError || partner?.role !== "manager") {
      return Response.json(
        { ok: false, error: partnerError?.message || "Partner override must target a manager profile." },
        { status: partnerError ? 500 : 400 }
      );
    }
  }
  const update = {
    rule_key: nextRule.rule_key,
    rule_type: nextRule.rule_type,
    value: nextRule.value,
    duration_days: nextRule.duration_days ?? null,
    target_partner_id: nextRule.target_partner_id ?? null,
    effective_from: nextRule.effective_from,
    effective_until: nextRule.effective_until ?? null,
    is_active: body.is_active ?? oldRule.is_active,
    updated_by: authorization.user.id,
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await authorization.admin
    .from("platform_pricing_rules")
    .update(update)
    .eq("id", body.id)
    .select("*")
    .single();
  if (error || !data) {
    return Response.json({ ok: false, error: error?.message || "Pricing rule could not be updated." }, { status: 500 });
  }

  const auditError = await writeAdminAuditLog(authorization.admin, {
    actorId: authorization.user.id,
    action: "pricing_rule_updated",
    entityType: "platform_pricing_rule",
    entityId: data.id,
    oldValue: oldRule,
    newValue: data,
    reason: typeof body.reason === "string" ? body.reason : null,
  });
  if (auditError) {
    return Response.json({ ok: false, error: "Pricing rule was updated, but audit logging failed." }, { status: 500 });
  }
  return Response.json({ ok: true, rule: data });
}
