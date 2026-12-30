import {
  createHmac,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { cookies } from "next/headers";

export const CARETAKER_COOKIE_NAME = "pa_caretaker_session";
const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

function getSessionSecret() {
  const secret = process.env.CARETAKER_SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error(
      "CARETAKER_SESSION_SECRET must be configured with at least 32 characters."
    );
  }
  return secret;
}

export function verifyCaretakerPin(pin: string, storedHash: string | null) {
  if (!storedHash) return false;
  const [salt, encodedHash] = storedHash.split(":");
  if (!salt || !encodedHash || !/^[0-9a-f]{128}$/i.test(encodedHash)) {
    return false;
  }
  const expected = Buffer.from(encodedHash, "hex");
  const actual = scryptSync(pin, salt, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function sign(payload: string, secret: string) {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createCaretakerSession(propertyId: string) {
  const secret = getSessionSecret();
  const payload = Buffer.from(
    JSON.stringify({
      propertyId,
      expiresAt: Date.now() + SESSION_MAX_AGE_SECONDS * 1000,
    })
  ).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

export async function readCaretakerSession() {
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch {
    return { propertyId: null, error: "Caretaker session signing is not configured." };
  }

  const token = (await cookies()).get(CARETAKER_COOKIE_NAME)?.value;
  if (!token) return { propertyId: null, error: "Caretaker sign-in is required." };
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) {
    return { propertyId: null, error: "Caretaker session is invalid." };
  }

  const expected = Buffer.from(sign(payload, secret));
  const supplied = Buffer.from(signature);
  if (
    expected.length !== supplied.length ||
    !timingSafeEqual(expected, supplied)
  ) {
    return { propertyId: null, error: "Caretaker session is invalid." };
  }

  try {
    const data = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    ) as { propertyId?: unknown; expiresAt?: unknown };
    if (
      typeof data.propertyId !== "string" ||
      typeof data.expiresAt !== "number" ||
      data.expiresAt <= Date.now()
    ) {
      return { propertyId: null, error: "Caretaker session has expired." };
    }
    return { propertyId: data.propertyId, error: null };
  } catch {
    return { propertyId: null, error: "Caretaker session is invalid." };
  }
}

export const caretakerSessionCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/api/caretaker",
  maxAge: SESSION_MAX_AGE_SECONDS,
};
