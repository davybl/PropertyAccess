import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { readCaretakerSession } from "@/lib/caretaker-session";
import {
  isValidIssuePhoto,
  removeManagerIssuePhotos,
  uploadManagerIssuePhoto,
} from "@/lib/manager-issue-photos";

const ISSUE_CATEGORIES = [
  "Plumbing",
  "Electrical / Tokens",
  "Lock / Door",
  "Roof / Leak",
  "Paint / Walls",
  "Drainage / Toilet",
  "Water Supply",
  "Security",
  "Other",
];

function failure(error: string, status = 400) {
  return Response.json({ ok: false, error }, { status });
}

function currentNairobiMonth() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  return `${year}-${month}`;
}

function previousMonth(month: string) {
  const [year, value] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, value - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function getSessionProperty() {
  const session = await readCaretakerSession();
  if (!session.propertyId) {
    return {
      error: failure(
        session.error ?? "Caretaker sign-in is required.",
        session.error?.includes("not configured") ? 503 : 401
      ),
      propertyId: null,
    };
  }
  return { error: null, propertyId: session.propertyId };
}

export async function GET() {
  const { error: sessionError, propertyId } = await getSessionProperty();
  if (sessionError) return sessionError;
  if (!propertyId) return failure("Caretaker sign-in is required.", 401);

  const admin = createAdminClient();
  const { data: property, error: propertyError } = await admin
    .from("manager_properties")
    .select("id, property_code")
    .eq("id", propertyId)
    .maybeSingle();
  if (propertyError || !property) {
    return failure(propertyError?.message || "Property access was revoked.", propertyError ? 500 : 401);
  }
  const { data: units, error: unitError } = await admin
    .from("property_units")
    .select("id, unit_label, unit_type")
    .eq("manager_property_id", propertyId)
    .order("unit_label");
  if (unitError) return failure(unitError.message, 500);

  return Response.json({
    ok: true,
    propertyCode: property.property_code,
    units: units ?? [],
  });
}

export async function POST(request: Request) {
  const { error: sessionError, propertyId } = await getSessionProperty();
  if (sessionError) return sessionError;
  if (!propertyId) return failure("Caretaker sign-in is required.", 401);

  const admin = createAdminClient();
  const { data: property, error: propertyError } = await admin
    .from("manager_properties")
    .select("id, manager_id")
    .eq("id", propertyId)
    .maybeSingle();
  if (propertyError || !property) {
    return failure(propertyError?.message || "Property access was revoked.", propertyError ? 500 : 401);
  }

  if (request.headers.get("content-type")?.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return failure("Issue form data could not be read.");
    }
    const unitId = form.get("unitId");
    const category = form.get("category");
    const title = form.get("title");
    const description = form.get("description");
    const beforeValue = form.get("beforePhoto");
    const afterValue = form.get("afterPhoto");
    if (
      typeof unitId !== "string" ||
      typeof category !== "string" ||
      (!ISSUE_CATEGORIES.includes(category) &&
        (category.trim().length < 2 || category.trim().length > 60)) ||
      typeof title !== "string" ||
      !title.trim() ||
      typeof description !== "string"
    ) {
      return failure("Repair issue details are invalid.");
    }
    for (const [label, value] of [
      ["Before", beforeValue],
      ["After", afterValue],
    ] as const) {
      if (value !== null && value !== "" && !isValidIssuePhoto(value)) {
        return failure(`${label} photo must be JPEG, PNG, WebP, or AVIF and no larger than 5 MB.`);
      }
    }
    const { data: unit, error: unitError } = await admin
      .from("property_units")
      .select("id")
      .eq("id", unitId)
      .eq("manager_property_id", propertyId)
      .maybeSingle();
    if (unitError || !unit) return failure(unitError?.message || "Unit not found.", unitError ? 500 : 404);

    const issueId = randomUUID();
    const paths: string[] = [];
    const beforePath = isValidIssuePhoto(beforeValue)
      ? await uploadManagerIssuePhoto(admin, beforeValue, property.manager_id, propertyId, issueId, "before")
      : { path: null, error: null };
    if (beforePath.error) return failure(beforePath.error, 500);
    if (beforePath.path) paths.push(beforePath.path);
    const afterPath = isValidIssuePhoto(afterValue)
      ? await uploadManagerIssuePhoto(admin, afterValue, property.manager_id, propertyId, issueId, "after")
      : { path: null, error: null };
    if (afterPath.error) {
      const cleanupError = await removeManagerIssuePhotos(admin, paths);
      if (cleanupError) {
        console.error("Could not remove a partial caretaker photo upload.", {
          issueId,
          error: cleanupError.message,
        });
      }
      return failure(afterPath.error, 500);
    }
    if (afterPath.path) paths.push(afterPath.path);

    const { error: insertError } = await admin.from("unit_issues").insert({
      id: issueId,
      unit_id: unit.id,
      category,
      title: title.trim(),
      description: description.trim(),
      who_pays: "shared",
      repair_cost_kes: 0,
      status: "open",
      before_photo_url: beforePath.path,
      after_photo_url: afterPath.path,
      reported_by: "caretaker",
    });
    if (insertError) {
      const cleanupError = await removeManagerIssuePhotos(admin, paths);
      if (cleanupError) {
        console.error("Could not remove photos for a failed caretaker issue insert.", {
          issueId,
          error: cleanupError.message,
        });
      }
      return failure(insertError.message, 500);
    }
    return Response.json({ ok: true });
  }

  let body: Record<string, unknown>;
  try {
    const value: unknown = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return failure("Request body must be an object.");
    }
    body = value as Record<string, unknown>;
  } catch {
    return failure("Invalid caretaker request.");
  }

  if (body.action === "flag_vacant") {
    if (typeof body.unitId !== "string") return failure("Choose a valid unit.");
    const { data, error } = await admin
      .from("property_units")
      .update({ vacancy_flagged_by_caretaker: true })
      .eq("id", body.unitId)
      .eq("manager_property_id", propertyId)
      .select("id")
      .maybeSingle();
    if (error || !data) return failure(error?.message || "Unit not found.", error ? 500 : 404);
    return Response.json({ ok: true });
  }

  if (body.action === "record_water_reading") {
    const month = body.billingMonth;
    const reading = body.currentReading;
    if (
      typeof body.unitId !== "string" ||
      month !== currentNairobiMonth() ||
      typeof reading !== "number" ||
      !Number.isFinite(reading) ||
      reading < 0
    ) {
      return failure("Enter a non-negative current water reading for this month.");
    }
    const { data: unit, error: unitError } = await admin
      .from("property_units")
      .select("id, monthly_rent_kes, default_garbage_fee_kes, water_rate_per_unit_kes")
      .eq("id", body.unitId)
      .eq("manager_property_id", propertyId)
      .maybeSingle();
    if (unitError || !unit) return failure(unitError?.message || "Unit not found.", unitError ? 500 : 404);

    const previous = previousMonth(month);
    const { data: existing, error: existingError } = await admin
      .from("unit_monthly_ledger")
      .select("*")
      .eq("unit_id", unit.id)
      .eq("billing_month", month)
      .maybeSingle();
    if (existingError) return failure(existingError.message, 500);

    let waterPrevious: number;
    let rentDue: number;
    let garbageFee: number;
    let arrears: number;
    let otherCharges: number;
    let amountPaid: number;
    if (existing) {
      waterPrevious = Number(existing.water_prev_reading);
      rentDue = Number(existing.rent_due_kes);
      garbageFee = Number(existing.garbage_fee_kes);
      arrears = Number(existing.arrears_carried_forward_kes);
      otherCharges = Number(existing.other_charges_kes);
      amountPaid = Number(existing.amount_paid_kes);
    } else {
      const { data: prior, error: priorError } = await admin
        .from("unit_monthly_ledger")
        .select("water_curr_reading, balance_kes")
        .eq("unit_id", unit.id)
        .eq("billing_month", previous)
        .maybeSingle();
      if (priorError) return failure(priorError.message, 500);
      waterPrevious = Number(prior?.water_curr_reading ?? 0);
      rentDue = Number(unit.monthly_rent_kes);
      garbageFee = Number(unit.default_garbage_fee_kes);
      arrears = Number(prior?.balance_kes ?? 0);
      otherCharges = 0;
      amountPaid = 0;
    }
    const waterCharge = Math.max(
      0,
      Math.round((reading - waterPrevious) * Number(unit.water_rate_per_unit_kes))
    );
    const totalDue =
      rentDue + waterCharge + garbageFee + otherCharges + arrears;
    const balance = Math.max(0, totalDue - amountPaid);
    const ledgerUpdate = {
      water_curr_reading: reading,
      water_charge_kes: waterCharge,
      total_due_kes: totalDue,
      balance_kes: balance,
      status:
        balance === 0 && totalDue > 0
          ? "paid"
          : amountPaid > 0
            ? "partial"
            : "unpaid",
    };
    const result = existing
      ? await admin
          .from("unit_monthly_ledger")
          .update(ledgerUpdate)
          .eq("id", existing.id)
      : await admin.from("unit_monthly_ledger").insert({
          unit_id: unit.id,
          billing_month: month,
          rent_due_kes: rentDue,
          water_prev_reading: waterPrevious,
          garbage_fee_kes: garbageFee,
          other_charges_kes: otherCharges,
          arrears_carried_forward_kes: arrears,
          amount_paid_kes: amountPaid,
          ...ledgerUpdate,
        });
    if (result.error) return failure(result.error.message, 500);
    return Response.json({ ok: true });
  }

  return failure("Unsupported caretaker action.");
}
