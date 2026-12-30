import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { connection } from "next/server";

function getActiveRulesQuery(
  admin: ReturnType<typeof createAdminClient>,
  now: string,
  partnerId: string | null
) {
  const query = admin
    .from("platform_pricing_rules")
    .select("id, rule_key, rule_type, value, duration_days, effective_from, effective_until, target_partner_id")
    .eq("is_active", true)
    .lte("effective_from", now)
    .or(`effective_until.is.null,effective_until.gt.${now}`);
  return partnerId
    ? query.eq("target_partner_id", partnerId)
    : query.is("target_partner_id", null);
}

export async function GET() {
  await connection();
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const queries = [getActiveRulesQuery(admin, now, null)];
  if (user) queries.push(getActiveRulesQuery(admin, now, user.id));
  const results = await Promise.all(queries);
  const failedQuery = results.find((result) => result.error);
  if (failedQuery?.error) {
    console.error("Could not load public pricing rules.", { error: failedQuery.error.message });
    return Response.json({ ok: false, error: "Pricing is temporarily unavailable." }, { status: 500 });
  }

  const byKey = new Map<
    string,
    NonNullable<(typeof results)[number]["data"]>[number]
  >();
  const applicableRules = results.flatMap((result) => result.data ?? []).sort((left, right) => {
    const leftOverride = left.target_partner_id === user?.id ? 1 : 0;
    const rightOverride = right.target_partner_id === user?.id ? 1 : 0;
    return (
      rightOverride - leftOverride ||
      Date.parse(right.effective_from) - Date.parse(left.effective_from)
    );
  });
  for (const rule of applicableRules) {
    if (!byKey.has(rule.rule_key)) byKey.set(rule.rule_key, rule);
  }

  return Response.json(
    { ok: true, rules: Array.from(byKey.values()) },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
