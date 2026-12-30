import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  CARETAKER_COOKIE_NAME,
  caretakerSessionCookieOptions,
  createCaretakerSession,
  verifyCaretakerPin,
} from "@/lib/caretaker-session";

function errorResponse(error: string, status = 400) {
  return Response.json({ ok: false, error }, { status });
}

export async function POST(request: Request) {
  if (
    !process.env.CARETAKER_SESSION_SECRET ||
    process.env.CARETAKER_SESSION_SECRET.length < 32
  ) {
    console.error("Caretaker PIN login cannot issue a secure session: CARETAKER_SESSION_SECRET is missing or too short.");
    return errorResponse(
      "Caretaker sign-in is not configured. Please contact the property manager.",
      503
    );
  }

  let body: Record<string, unknown>;
  try {
    const value: unknown = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return errorResponse("Enter the property code and PIN.");
    }
    body = value as Record<string, unknown>;
  } catch {
    return errorResponse("Invalid sign-in request.");
  }

  if (
    typeof body.propertyCode !== "string" ||
    !/^[A-Z0-9-]{4,16}$/i.test(body.propertyCode.trim()) ||
    typeof body.pin !== "string" ||
    !/^\d{4,6}$/.test(body.pin)
  ) {
    return errorResponse("Enter a valid property code and 4–6 digit PIN.");
  }

  const admin = createAdminClient();
  const { data: property, error } = await admin
    .from("manager_properties")
    .select("id, property_code, caretaker_pin_hash, caretaker_failed_attempts, caretaker_locked_until")
    .eq("property_code", body.propertyCode.trim().toUpperCase())
    .maybeSingle();
  if (error) {
    console.error("Caretaker property lookup failed.", { error: error.message });
    return errorResponse("Caretaker sign-in is temporarily unavailable.", 500);
  }
  if (!property || !property.caretaker_pin_hash) {
    return errorResponse("Property code or PIN is incorrect.", 401);
  }

  if (
    property.caretaker_locked_until &&
    Date.parse(property.caretaker_locked_until) > Date.now()
  ) {
    const retrySeconds = Math.ceil(
      (Date.parse(property.caretaker_locked_until) - Date.now()) / 1000
    );
    return Response.json(
      { ok: false, error: "Too many incorrect PIN attempts. Try again in 15 minutes." },
      { status: 429, headers: { "Retry-After": String(retrySeconds) } }
    );
  }
  if (
    property.caretaker_locked_until &&
    Date.parse(property.caretaker_locked_until) <= Date.now()
  ) {
    const { error: unlockError } = await admin
      .from("manager_properties")
      .update({ caretaker_failed_attempts: 0, caretaker_locked_until: null })
      .eq("id", property.id);
    if (unlockError) {
      console.error("Could not clear expired caretaker PIN lockout.", {
        propertyId: property.id,
        error: unlockError.message,
      });
      return errorResponse("Sign-in is temporarily unavailable.", 500);
    }
  }

  if (!verifyCaretakerPin(body.pin, property.caretaker_pin_hash)) {
    const { data: attempt, error: attemptError } = await admin.rpc(
      "record_caretaker_pin_failure",
      { p_property_id: property.id }
    );
    if (attemptError) {
      console.error("Could not record caretaker PIN failure.", {
        propertyId: property.id,
        error: attemptError.message,
      });
      return errorResponse("Sign-in attempt could not be recorded.", 500);
    }
    const locked = Boolean(attempt?.locked_until);
    return errorResponse(
      locked
        ? "Too many incorrect PIN attempts. Try again in 15 minutes."
        : "Property code or PIN is incorrect.",
      locked ? 429 : 401
    );
  }

  const { error: resetError } = await admin
    .from("manager_properties")
    .update({ caretaker_failed_attempts: 0, caretaker_locked_until: null })
    .eq("id", property.id);
  if (resetError) {
    console.error("Could not reset caretaker PIN failures.", {
      propertyId: property.id,
      error: resetError.message,
    });
    return errorResponse("Sign-in could not be completed.", 500);
  }

  const token = createCaretakerSession(property.id);
  const cookieStore = await cookies();
  cookieStore.set(CARETAKER_COOKIE_NAME, token, caretakerSessionCookieOptions);
  return Response.json({ ok: true });
}

export async function DELETE() {
  const cookieStore = await cookies();
  cookieStore.set(CARETAKER_COOKIE_NAME, "", {
    ...caretakerSessionCookieOptions,
    maxAge: 0,
  });
  return Response.json({ ok: true });
}
