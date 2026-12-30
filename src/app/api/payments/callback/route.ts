import { createAdminClient } from "@/lib/supabase/admin";

interface CallbackMetadataItem {
  Name: string;
  Value?: string | number;
}

interface DarajaCallbackPayload {
  Body?: {
    stkCallback?: {
      MerchantRequestID?: string;
      CheckoutRequestID?: string;
      ResultCode?: number | string | null;
      ResultDesc?: string | null;
      CallbackMetadata?: {
        Item?: CallbackMetadataItem[];
      };
    };
  };
}

function acceptedCallback() {
  return Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
}

function invalidCallback(message: string) {
  return Response.json({ ok: false, error: message }, { status: 400 });
}

export async function POST(request: Request) {
  let checkoutRequestId: string | null = null;
  let merchantRequestId: string | null = null;
  let receiptNumber: string | null = null;

  const expectedToken = process.env.DARAJA_CALLBACK_SECRET;
  const suppliedToken = new URL(request.url).searchParams.get("token");
  if (!suppliedToken) {
    return Response.json({ ok: false, error: "Invalid callback token." }, { status: 401 });
  }

  if (!expectedToken) {
    console.error("DARAJA_CALLBACK_SECRET is not configured.");
    return Response.json(
      { ok: false, error: "Callback authentication is not configured." },
      { status: 500 }
    );
  }

  if (suppliedToken !== expectedToken) {
    return Response.json({ ok: false, error: "Invalid callback token." }, { status: 401 });
  }

  let payload: DarajaCallbackPayload;
  try {
    payload = (await request.json()) as DarajaCallbackPayload;
  } catch {
    return invalidCallback("Invalid callback JSON.");
  }

  const callback = payload?.Body?.stkCallback;
  if (!callback) {
    console.warn("Daraja callback did not include an STK callback body.");
    return invalidCallback("Missing STK callback body.");
  }

  checkoutRequestId = callback.CheckoutRequestID ?? null;
  merchantRequestId = callback.MerchantRequestID ?? null;
  if (!checkoutRequestId) {
    console.warn("Daraja callback did not include a CheckoutRequestID.");
    return invalidCallback("Missing CheckoutRequestID.");
  }

  const rawResultCode = callback.ResultCode;
  if (
    rawResultCode === null ||
    rawResultCode === undefined ||
    (typeof rawResultCode === "string" && rawResultCode.trim() === "")
  ) {
    console.warn("Daraja callback did not include a valid ResultCode.", {
      checkoutRequestId,
      merchantRequestId,
    });
    return invalidCallback("Missing ResultCode.");
  }

  const resultCode =
    typeof rawResultCode === "number" ? rawResultCode : Number(rawResultCode);
  if (!Number.isSafeInteger(resultCode)) {
    console.warn("Daraja callback contained an invalid ResultCode.", {
      checkoutRequestId,
      merchantRequestId,
    });
    return invalidCallback("Invalid ResultCode.");
  }

  const metadata = callback.CallbackMetadata?.Item ?? [];
  const getMetadataValue = (name: string) =>
    metadata.find((item) => item.Name === name)?.Value;
  const rawAmount = getMetadataValue("Amount");
  const rawReceipt = getMetadataValue("MpesaReceiptNumber");
  const rawPhoneNumber = getMetadataValue("PhoneNumber");

  let amountKes: number | null = null;
  if (rawAmount !== undefined) {
    const parsedAmount =
      typeof rawAmount === "number" ? rawAmount : Number(rawAmount);
    if (!Number.isFinite(parsedAmount)) {
      return invalidCallback("Invalid callback Amount.");
    }
    amountKes = parsedAmount;
  }

  receiptNumber = rawReceipt ? String(rawReceipt) : null;
  if (rawPhoneNumber !== undefined) {
    console.info("Daraja callback payer phone received.", {
      checkoutRequestId,
      merchantRequestId,
      phoneNumber: String(rawPhoneNumber),
    });
  }

  try {
    const admin = createAdminClient();
    const { data: transaction, error: transactionError } = await admin
      .from("mpesa_transactions")
      .select("id, checkout_type")
      .eq("checkout_request_id", checkoutRequestId)
      .maybeSingle();
    if (transactionError) {
      throw new Error(`Could not identify callback transaction: ${transactionError.message}`);
    }

    const { data, error } =
      transaction?.checkout_type === "manager_subscription"
        ? await admin.rpc("complete_manager_subscription_transaction", {
            p_transaction_id: transaction.id,
            p_checkout_request_id: checkoutRequestId,
            p_merchant_request_id: merchantRequestId,
            p_receipt: receiptNumber,
            p_amount_kes: amountKes,
            p_result_code: resultCode,
            p_result_desc: callback.ResultDesc ?? null,
          })
        : await admin.rpc("complete_mpesa_transaction", {
            p_checkout_request_id: checkoutRequestId,
            p_merchant_request_id: merchantRequestId,
            p_receipt: receiptNumber,
            p_amount_kes: amountKes,
            p_result_code: resultCode,
            p_result_desc: callback.ResultDesc ?? null,
            p_pass_duration_days: 7,
          });

    if (error) {
      throw new Error(`complete_mpesa_transaction RPC failed: ${error.message}`);
    }

    if (data?.outcome === "rejected") {
      console.warn("Daraja callback was rejected as a permanent mismatch.", {
        checkoutRequestId,
        merchantRequestId,
        receiptNumber,
        reason: data.reason,
      });
    } else if (data?.outcome === "ignored") {
      console.info("Daraja callback was already finalized or did not match a transaction.", {
        checkoutRequestId,
        merchantRequestId,
        receiptNumber,
      });
    } else {
      console.info("Daraja callback processed.", {
        checkoutRequestId,
        merchantRequestId,
        receiptNumber,
        outcome: data?.outcome,
      });
    }

    return acceptedCallback();
  } catch (error) {
    console.error("CRITICAL: Daraja callback processing failed.", {
      checkoutRequestId,
      merchantRequestId,
      receiptNumber,
      error: error instanceof Error ? error.message : "Unknown error",
    });
    return Response.json(
      { ok: false, error: "Callback processing failed." },
      { status: 500 }
    );
  }
}
