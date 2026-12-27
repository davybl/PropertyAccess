import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { initiateDarajaStkPush, normalizeKenyanPhone } from "@/lib/mpesa";
import type { PropertyCategory } from "@/types/property";

const VALID_CATEGORIES: PropertyCategory[] = [
  "rent",
  "buy",
  "land",
  "auction",
];

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json(
        { ok: false, error: "Please sign in before paying." },
        { status: 401 }
      );
    }

    const body = (await request.json()) as {
      listingId?: string;
      category?: string;
      phoneNumber?: string;
    };

    const category = body.category as PropertyCategory;
    if (!category || !VALID_CATEGORIES.includes(category)) {
      return NextResponse.json(
        { ok: false, error: "Invalid property category." },
        { status: 400 }
      );
    }

    const normalizedPhone = normalizeKenyanPhone(body.phoneNumber || "");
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

    // Prevent accidental double-payment if user already holds an active 7-day pass
    const { data: existingPass, error: passCheckError } = await supabase
      .from("category_passes")
      .select("id")
      .eq("user_id", user.id)
      .eq("category", category)
      .gt("expires_at", new Date().toISOString())
      .limit(1)
      .maybeSingle();

    if (passCheckError) {
      return NextResponse.json(
        { ok: false, error: `Could not verify existing pass: ${passCheckError.message}` },
        { status: 500 }
      );
    }

    if (existingPass) {
      return NextResponse.json({
        ok: true,
        alreadyHasPass: true,
      });
    }

    const admin = createAdminClient();
    const cutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const { count, error: rateLimitError } = await admin
      .from("mpesa_transactions")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id)
      .gte("created_at", cutoff);

    if (rateLimitError) {
      return NextResponse.json(
        { ok: false, error: `Could not verify payment request limit: ${rateLimitError.message}` },
        { status: 500 }
      );
    }

    if ((count ?? 0) >= 3) {
      return NextResponse.json(
        {
          ok: false,
          error: "Too many payment requests. Please wait 5 minutes before trying again.",
        },
        { status: 429, headers: { "Retry-After": "300" } }
      );
    }

    const { data: txRow, error: insertError } = await admin
      .from("mpesa_transactions")
      .insert({
        user_id: user.id,
        listing_id: body.listingId || null,
        category,
        phone_number: normalizedPhone,
        amount_kes: 200,
        status: "initiating",
      })
      .select("id")
      .single();

    if (insertError || !txRow) {
      return NextResponse.json(
        {
          ok: false,
          error: insertError?.message || "Failed to record pending payment.",
        },
        { status: 500 }
      );
    }

    let darajaRes;
    try {
      darajaRes = await initiateDarajaStkPush({
        phoneNumber: normalizedPhone,
        amountKes: 200,
        accountReference: `PA-${category.toUpperCase()}`,
        transactionDesc: `${category} Pass`,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to initiate M-Pesa prompt.";
      const { error: updateError } = await admin
        .from("mpesa_transactions")
        .update({ status: "failed", result_desc: message })
        .eq("id", txRow.id);

      if (updateError) {
        console.error("CRITICAL: Failed to mark rejected STK request as failed.", {
          transactionId: txRow.id,
          error: updateError.message,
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
      .eq("id", txRow.id)
      .eq("status", "initiating")
      .select("id")
      .maybeSingle();

    if (saveError || !savedTransaction) {
      console.error("CRITICAL: STK Push succeeded but transaction IDs were not saved.", {
        transactionId: txRow.id,
        checkoutRequestId: darajaRes.CheckoutRequestID,
        merchantRequestId: darajaRes.MerchantRequestID,
        error: saveError?.message || "The initiating transaction was not updated.",
      });
      return NextResponse.json(
        {
          ok: false,
          error:
            "M-Pesa prompt was sent, but payment tracking could not be saved. Contact support with transaction reference " +
            txRow.id,
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      transactionId: txRow.id,
      checkoutRequestId: darajaRes.CheckoutRequestID,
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
