import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { initiateDarajaStkPush, normalizeKenyanPhone } from "@/lib/mpesa";
import { isUuid } from "@/lib/server-authorization";
import type { PropertyCategory } from "@/types/property";

const VALID_CATEGORIES: PropertyCategory[] = ["rent", "buy", "land", "auction"];

interface CheckoutResult {
  outcome:
    | "already_has_pass"
    | "rate_limited"
    | "invalid_listing"
    | "invalid_promo"
    | "pricing_unavailable"
    | "free"
    | "created";
  error?: string;
  transaction_id?: string;
  final_amount_kes?: number;
  duration_days?: number;
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { ok: false, error: "Please sign in before paying." },
        { status: 401 }
      );
    }

    let body: {
      listingId?: unknown;
      category?: unknown;
      phoneNumber?: unknown;
      promoCode?: unknown;
    };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { ok: false, error: "Invalid JSON request." },
        { status: 400 }
      );
    }

    if (
      !body ||
      typeof body !== "object" ||
      typeof body.category !== "string" ||
      !VALID_CATEGORIES.includes(body.category as PropertyCategory) ||
      (body.listingId !== undefined && body.listingId !== null && !isUuid(body.listingId)) ||
      (body.phoneNumber !== undefined && typeof body.phoneNumber !== "string") ||
      (body.promoCode !== undefined && typeof body.promoCode !== "string")
    ) {
      return NextResponse.json(
        { ok: false, error: "Invalid checkout request." },
        { status: 400 }
      );
    }

    const category = body.category as PropertyCategory;
    const normalizedPhone = normalizeKenyanPhone(
      typeof body.phoneNumber === "string" ? body.phoneNumber : ""
    );
    if (!normalizedPhone) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Enter a valid Kenyan Safaricom/M-Pesa number (e.g., 0711431522).",
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data, error } = await admin.rpc("create_category_pass_checkout", {
      p_user_id: user.id,
      p_listing_id: typeof body.listingId === "string" ? body.listingId : null,
      p_category: category,
      p_phone_number: normalizedPhone,
      p_promo_code:
        typeof body.promoCode === "string" && body.promoCode.trim()
          ? body.promoCode.trim()
          : null,
    });

    if (error) {
      console.error("Could not create priced checkout.", {
        userId: user.id,
        error: error.message,
      });
      return NextResponse.json(
        { ok: false, error: "Could not create payment request." },
        { status: 500 }
      );
    }

    const checkout = data as CheckoutResult | null;
    if (!checkout) {
      return NextResponse.json(
        { ok: false, error: "Checkout did not return a result." },
        { status: 500 }
      );
    }
    if (checkout.outcome === "rate_limited") {
      return NextResponse.json(
        {
          ok: false,
          error: "Too many payment requests. Please wait 5 minutes before trying again.",
        },
        { status: 429, headers: { "Retry-After": "300" } }
      );
    }
    if (checkout.outcome === "already_has_pass") {
      return NextResponse.json({ ok: true, alreadyHasPass: true });
    }
    if (checkout.outcome === "invalid_listing") {
      return NextResponse.json(
        { ok: false, error: "Listing is unavailable." },
        { status: 404 }
      );
    }
    if (checkout.outcome === "invalid_promo") {
      return NextResponse.json(
        { ok: false, error: checkout.error || "Promo code is invalid." },
        { status: 400 }
      );
    }
    if (checkout.outcome === "pricing_unavailable") {
      return NextResponse.json(
        { ok: false, error: checkout.error || "Pass pricing is temporarily unavailable." },
        { status: 503 }
      );
    }
    if (!checkout.transaction_id || checkout.final_amount_kes === undefined) {
      return NextResponse.json(
        { ok: false, error: "Checkout could not be recorded." },
        { status: 500 }
      );
    }
    if (checkout.outcome === "free") {
      return NextResponse.json({
        ok: true,
        freePassActivated: true,
        transactionId: checkout.transaction_id,
        durationDays: checkout.duration_days,
      });
    }

    let darajaRes;
    try {
      darajaRes = await initiateDarajaStkPush({
        phoneNumber: normalizedPhone,
        amountKes: checkout.final_amount_kes,
        accountReference: `PA-${category.toUpperCase()}`,
        transactionDesc: `${category} Pass`,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to initiate M-Pesa prompt.";
      const { error: updateError } = await admin
        .from("mpesa_transactions")
        .update({ status: "failed", result_desc: message })
        .eq("id", checkout.transaction_id)
        .eq("status", "initiating");
      const { error: releaseError } = await admin.rpc(
        "release_category_pass_promo",
        { p_transaction_id: checkout.transaction_id }
      );

      if (updateError || releaseError) {
        console.error("CRITICAL: Failed to clean up rejected STK checkout.", {
          transactionId: checkout.transaction_id,
          updateError: updateError?.message,
          releaseError: releaseError?.message,
        });
      }

      return NextResponse.json({ ok: false, error: message }, { status: 502 });
    }

    const { data: savedTransaction, error: saveError } = await admin
      .from("mpesa_transactions")
      .update({
        checkout_request_id: darajaRes.CheckoutRequestID,
        merchant_request_id: darajaRes.MerchantRequestID,
        status: "pending",
      })
      .eq("id", checkout.transaction_id)
      .eq("status", "initiating")
      .select("id")
      .maybeSingle();

    if (saveError || !savedTransaction) {
      console.error("CRITICAL: STK Push succeeded but transaction IDs were not saved.", {
        transactionId: checkout.transaction_id,
        checkoutRequestId: darajaRes.CheckoutRequestID,
        merchantRequestId: darajaRes.MerchantRequestID,
        error: saveError?.message || "The initiating transaction was not updated.",
      });
      return NextResponse.json(
        {
          ok: false,
          error:
            "M-Pesa prompt was sent, but payment tracking could not be saved. Contact support with transaction reference " +
            checkout.transaction_id,
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      transactionId: checkout.transaction_id,
      checkoutRequestId: darajaRes.CheckoutRequestID,
      finalAmountKes: checkout.final_amount_kes,
      durationDays: checkout.duration_days,
      customerMessage:
        darajaRes.CustomerMessage ||
        "M-Pesa prompt sent. Enter your PIN on your phone.",
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to initiate M-Pesa prompt.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
