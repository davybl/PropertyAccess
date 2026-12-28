import { createAdminClient } from "@/lib/supabase/admin";
import { connection } from "next/server";

export async function GET() {
  await connection();
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("platform_pricing_rules")
    .select("id, rule_key, rule_type, value, duration_days, effective_from, effective_until")
    .eq("is_active", true)
    .is("target_partner_id", null)
    .lte("effective_from", now)
    .or(`effective_until.is.null,effective_until.gt.${now}`)
    .order("effective_from", { ascending: false });

  if (error) {
    console.error("Could not load public pricing rules.", { error: error.message });
    return Response.json({ ok: false, error: "Pricing is temporarily unavailable." }, { status: 500 });
  }

  const byKey = new Map<string, (typeof data)[number]>();
  for (const rule of data ?? []) {
    if (!byKey.has(rule.rule_key)) byKey.set(rule.rule_key, rule);
  }

  return Response.json(
    { ok: true, rules: Array.from(byKey.values()) },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
