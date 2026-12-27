export function normalizeKenyanPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");

  if (digits.startsWith("254") && digits.length === 12) {
    const prefix = digits.slice(3, 4);
    if (prefix === "7" || prefix === "1") return digits;
    return null;
  }

  if (digits.startsWith("0") && digits.length === 10) {
    const prefix = digits.slice(1, 2);
    if (prefix === "7" || prefix === "1") return `254${digits.slice(1)}`;
    return null;
  }

  if ((digits.startsWith("7") || digits.startsWith("1")) && digits.length === 9) {
    return `254${digits}`;
  }

  return null;
}

export function getDarajaBaseUrl(): string {
  if (process.env.DARAJA_ENV === "production") {
    return "https://api.safaricom.co.ke";
  }

  if (process.env.DARAJA_ENV === "sandbox") {
    return "https://sandbox.safaricom.co.ke";
  }

  throw new Error('DARAJA_ENV must be set to "production" or "sandbox".');
}

function getDarajaCallbackUrl(): string {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  const callbackSecret = process.env.DARAJA_CALLBACK_SECRET;

  if (!appUrl || !callbackSecret) {
    throw new Error(
      "NEXT_PUBLIC_APP_URL and DARAJA_CALLBACK_SECRET must be configured."
    );
  }

  let parsedAppUrl: URL;
  try {
    parsedAppUrl = new URL(appUrl);
  } catch {
    throw new Error("NEXT_PUBLIC_APP_URL must be a valid public HTTPS URL.");
  }
  if (
    parsedAppUrl.protocol !== "https:" ||
    parsedAppUrl.pathname !== "/" ||
    parsedAppUrl.search ||
    parsedAppUrl.hash
  ) {
    throw new Error(
      "NEXT_PUBLIC_APP_URL must be a public HTTPS origin without a path or query."
    );
  }

  const callbackUrl = new URL("/api/payments/callback", parsedAppUrl);
  callbackUrl.searchParams.set("token", callbackSecret);
  return callbackUrl.toString();
}

export function generateEatTimestamp(): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";

  return `${part("year")}${part("month")}${part("day")}${part("hour")}${part(
    "minute"
  )}${part("second")}`;
}

export async function getDarajaAccessToken(): Promise<string> {
  const key = process.env.DARAJA_CONSUMER_KEY;
  const secret = process.env.DARAJA_CONSUMER_SECRET;

  if (!key || !secret) {
    throw new Error("DARAJA_CONSUMER_KEY and DARAJA_CONSUMER_SECRET are required.");
  }

  const credentials = Buffer.from(`${key}:${secret}`).toString("base64");
  const baseUrl = getDarajaBaseUrl();

  const res = await fetch(
    `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
    {
      method: "GET",
      headers: {
        Authorization: `Basic ${credentials}`,
      },
      cache: "no-store",
    }
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Daraja OAuth failed (${res.status}): ${text}`);
  }

  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) {
    throw new Error("Daraja OAuth response did not include access_token");
  }

  return data.access_token;
}

export interface StkPushParams {
  phoneNumber: string;
  amountKes: number;
  accountReference: string;
  transactionDesc: string;
}

export interface StkPushResponse {
  MerchantRequestID: string;
  CheckoutRequestID: string;
  ResponseCode: string;
  ResponseDescription: string;
  CustomerMessage: string;
}

export async function initiateDarajaStkPush(
  params: StkPushParams
): Promise<StkPushResponse> {
  const shortCode = process.env.DARAJA_SHORTCODE;
  const tillNumber = process.env.DARAJA_TILL_NUMBER;
  const passkey = process.env.DARAJA_PASSKEY;
  const phoneNumber = normalizeKenyanPhone(params.phoneNumber);

  if (!shortCode || !tillNumber || !passkey) {
    throw new Error(
      "DARAJA_SHORTCODE, DARAJA_TILL_NUMBER, and DARAJA_PASSKEY are required."
    );
  }

  if (!/^\d+$/.test(shortCode) || !/^\d+$/.test(tillNumber)) {
    throw new Error("DARAJA_SHORTCODE and DARAJA_TILL_NUMBER must be numeric.");
  }

  if (!phoneNumber) {
    throw new Error("A valid Kenyan M-Pesa phone number is required.");
  }

  const callbackUrl = getDarajaCallbackUrl();
  const timestamp = generateEatTimestamp();
  const password = Buffer.from(`${shortCode}${passkey}${timestamp}`).toString(
    "base64"
  );

  const accessToken = await getDarajaAccessToken();
  const baseUrl = getDarajaBaseUrl();

  const payload = {
    BusinessShortCode: shortCode,
    Password: password,
    Timestamp: timestamp,
    TransactionType: "CustomerBuyGoodsOnline",
    Amount: Math.round(params.amountKes),
    PartyA: phoneNumber,
    PartyB: tillNumber,
    PhoneNumber: phoneNumber,
    CallBackURL: callbackUrl,
    AccountReference: params.accountReference.slice(0, 12),
    TransactionDesc: params.transactionDesc.slice(0, 13),
  };

  const res = await fetch(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  });

  const data = await res.json();

  if (!res.ok || data.ResponseCode !== "0") {
    throw new Error(
      data.errorMessage ||
        data.ResponseDescription ||
        "Safaricom STK Push request was rejected"
    );
  }

  return data as StkPushResponse;
}
