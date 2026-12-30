import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { initiateDarajaStkPush, normalizeKenyanPhone } from "@/lib/mpesa";
import { isUuid } from "@/lib/server-authorization";
import type { PropertyCategory } from "@/types/property";

const VALID_CATEGORIES: PropertyCategory[] = ["rent", "buy", "land", "auction"];

function invalidCheckout(
  fieldErrors: Record<string, string[]> = {},
  formErrors: string[] = []
) {
  const flattened = { formErrors, fieldErrors };
  console.warn("Invalid M-Pesa checkout payload.", { validation: flattened });
  const message =
    Object.values(fieldErrors).flat()[0] ??
    formErrors[0] ??
    "Checkout request is invalid.";
  return NextResponse.json(
    { ok: false, error: message, validationErrors: flattened },
    { status: 400 }
  );
}

interface CheckoutResult {
  outcome:
    | "already_has_pass"
    | "rate_limited"
    | "invalid_listing"
    | "invalid_promo"
    | "pricing_unavailable"
    | "invalid_tier"
    | "invalid_phone"
    | "free"
    | "created";
  error?: string;
  transaction_id?: string;
  final_amount_kes?: number;
  duration_days?: number;
  tier?: "lite" | "portfolio" | "agency";
}

type ManagerSubscriptionTier = "lite" | "portfolio" | "agency";

function isManagerSubscriptionTier(value: unknown): value is ManagerSubscriptionTier {
  return value === "lite" || value === "portfolio" || value === "agency";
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

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return invalidCheckout({}, ["Request body must be valid JSON."]);
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return invalidCheckout({}, ["Request body must be a JSON object."]);
    }

    const body = payload as Record<string, unknown>;
    const fieldErrors: Record<string, string[]> = {};
    const addFieldError = (field: string, message: string) => {
      fieldErrors[field] = [...(fieldErrors[field] ?? []), message];
    };

    const checkoutTypeValue = body.checkoutType ?? "pass";
    if (checkoutTypeValue !== "pass" && checkoutTypeValue !== "manager_subscription") {
      addFieldError("checkoutType", "Choose a valid checkout type.");
    }
    const checkoutType =
      checkoutTypeValue === "manager_subscription"
        ? "manager_subscription"
        : "pass";
    const tier = body.tier;
    const subscriptionTier = isManagerSubscriptionTier(tier) ? tier : null;
    if (checkoutType === "manager_subscription" && !subscriptionTier) {
      addFieldError("tier", "Choose a valid manager subscription plan.");
    }

    const categoryValue =
      typeof body.category === "string" ? body.category.trim().toLowerCase() : "";
    const category = VALID_CATEGORIES.find((value) => value === categoryValue);
    if (checkoutType === "pass" && !category) {
      addFieldError("category", "Choose a valid pass category.");
    }

    let listingId: string | null = null;
    if (body.listingId !== undefined && body.listingId !== null) {
      if (typeof body.listingId === "string" && body.listingId.trim() === "") {
        listingId = null;
      } else if (
        typeof body.listingId === "string" &&
        isUuid(body.listingId.trim())
      ) {
        listingId = body.listingId.trim();
      } else {
        addFieldError("listingId", "The selected listing reference is invalid.");
      }
    }

    const rawPhone =
      typeof body.phoneNumber === "string" ? body.phoneNumber : "";
    if (body.phoneNumber !== undefined && typeof body.phoneNumber !== "string") {
      addFieldError("phoneNumber", "Enter the phone number as text.");
    }
    const normalizedPhone = normalizeKenyanPhone(rawPhone);
    if (!normalizedPhone) {
      addFieldError(
        "phoneNumber",
        "Enter a valid Kenyan mobile number, such as 0711431522."
      );
    }

    let promoCode: string | null = null;
    if (body.promoCode !== undefined && body.promoCode !== null) {
      if (typeof body.promoCode === "string") {
        promoCode = body.promoCode.trim() || null;
      } else {
        addFieldError("promoCode", "Promo code must be text or blank.");
      }
    }

    if (Object.keys(fieldErrors).length > 0) {
      return invalidCheckout(fieldErrors);
    }
    if (!normalizedPhone || (checkoutType === "pass" && !category)) {
      return invalidCheckout({}, ["Checkout details could not be validated."]);
    }

    const admin = createAdminClient();
    const checkoutRequest =
      checkoutType === "manager_subscription"
        ? subscriptionTier
          ? admin.rpc("create_manager_subscription_checkout", {
            p_manager_id: user.id,
            p_tier: subscriptionTier,
            p_phone_number: normalizedPhone,
            p_promo_code: promoCode,
          })
          : null
        : category
          ? admin.rpc("create_category_pass_checkout", {
            p_user_id: user.id,
            p_listing_id: listingId,
            p_category: category,
            p_phone_number: normalizedPhone,
            p_promo_code: promoCode,
          })
          : null;
    if (!checkoutRequest) {
      return invalidCheckout({}, ["Checkout details could not be validated."]);
    }
    const { data, error } = await checkoutRequest;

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
    if (checkout.outcome === "invalid_tier" || checkout.outcome === "invalid_phone") {
      return NextResponse.json(
        {
          ok: false,
          error:
            checkout.outcome === "invalid_tier"
              ? "Choose a valid manager subscription plan."
              : "Enter a valid Kenyan mobile number.",
        },
        { status: 400 }
      );
    }
    if (!checkout.transaction_id || checkout.final_amount_kes === undefined) {
      return NextResponse.json(
        { ok: false, error: "Checkout could not be recorded." },
        { status: 500 }
      );
    }
    if (checkout.outcome === "free") {
      if (checkoutType === "manager_subscription") {
        return NextResponse.json({
          ok: true,
          subscriptionActivated: true,
          transactionId: checkout.transaction_id,
          tier: checkout.tier ?? subscriptionTier,
        });
      }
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
        accountReference:
          checkoutType === "manager_subscription"
            ? `PA-MGR-${String(tier).toUpperCase()}`
            : `PA-${(category ?? "rent").toUpperCase()}`,
        transactionDesc:
          checkoutType === "manager_subscription"
            ? `Manager ${String(tier)} subscription`
            : `${category} Pass`,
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
