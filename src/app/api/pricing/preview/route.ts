import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/server-authorization";
import type { PropertyCategory } from "@/types/property";

const VALID_CATEGORIES: PropertyCategory[] = ["rent", "buy", "land", "auction"];

export async function POST(request: Request) {
  let body: {
    category?: unknown;
    promoCode?: unknown;
    listingId?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON request." }, { status: 400 });
  }

  if (
    !body ||
    typeof body !== "object" ||
    typeof body.category !== "string" ||
    !VALID_CATEGORIES.includes(body.category as PropertyCategory) ||
    (body.promoCode !== undefined && typeof body.promoCode !== "string") ||
    (body.listingId !== undefined && body.listingId !== null && !isUuid(body.listingId))
  ) {
    return Response.json({ ok: false, error: "Invalid pricing request." }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user) {
    return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
  }

  const admin = createAdminClient();
  let partnerId: string | null = null;
  if (body.listingId) {
    const { data: listing, error: listingError } = await admin
      .from("listings")
      .select("manager_id, category, status")
      .eq("id", body.listingId)
      .maybeSingle();
    if (listingError) {
      return Response.json({ ok: false, error: listingError.message }, { status: 500 });
    }
    if (
      !listing ||
      listing.status !== "active" ||
      listing.category !== body.category
    ) {
      return Response.json({ ok: false, error: "Listing is unavailable." }, { status: 404 });
    }
    partnerId = listing.manager_id;
  }

  const { data, error } = await admin.rpc("quote_category_pass", {
    p_user_id: user.id,
    p_category: body.category,
    p_partner_id: partnerId,
    p_promo_code:
      typeof body.promoCode === "string" && body.promoCode.trim()
        ? body.promoCode.trim()
        : null,
  });

  if (error) {
    console.error("Pricing preview RPC failed.", { userId: user.id, error: error.message });
    return Response.json({ ok: false, error: "Could not calculate checkout pricing." }, { status: 500 });
  }

  if (!data?.ok) {
    return Response.json({
      ok: false,
      error: data?.error || "Pricing is unavailable.",
    });
  }

  return Response.json({
    ok: true,
    list_amount_kes: data.list_amount_kes,
    discount_amount_kes: data.discount_amount_kes,
    final_amount_kes: data.final_amount_kes,
    duration_days: data.duration_days,
  });
}
