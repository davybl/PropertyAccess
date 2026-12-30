import { randomBytes, scryptSync } from "node:crypto";
import { authorizeServerRole, isUuid } from "@/lib/server-authorization";
import type { createAdminClient } from "@/lib/supabase/admin";
import {
  getManagerWorkspaceAccess,
  managerWriteBlockedMessage,
} from "@/lib/manager-workspace";

const UNIT_TYPES = [
  "Bedsitter",
  "Single Room",
  "1-Bedroom",
  "2-Bedroom",
  "3-Bedroom",
  "Studio",
  "Commercial/Shop",
  "Other",
] as const;
const BILLING_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
type AdminClient = ReturnType<typeof createAdminClient>;

function jsonError(error: string, status = 400) {
  return Response.json({ ok: false, error }, { status });
}

function csvCell(value: unknown) {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function previousMonth(month: string) {
  const [year, value] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, value - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function makePropertyCode() {
  return `PA${randomBytes(4).toString("hex").toUpperCase()}`;
}

function saltedPinHash(pin: string) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(pin, salt, 64).toString("hex")}`;
}

async function loadManagerUnits(admin: AdminClient, managerId: string) {
  const { data: properties, error: propertyError } = await admin
    .from("manager_properties")
    .select(
      "id, manager_id, property_name, location, property_code, rent_payment_instructions, caretaker_name, caretaker_phone, caretaker_pin_hash, created_at, updated_at"
    )
    .eq("manager_id", managerId)
    .order("created_at", { ascending: false });
  if (propertyError) return { properties: null, units: null, error: propertyError };

  const propertyIds = (properties ?? []).map((property) => property.id);
  if (propertyIds.length === 0) {
    return { properties: properties ?? [], units: [], error: null };
  }

  const { data: units, error: unitError } = await admin
    .from("property_units")
    .select("*")
    .in("manager_property_id", propertyIds)
    .order("created_at", { ascending: false });
  return {
    properties: properties ?? [],
    units: unitError ? null : units ?? [],
    error: unitError,
  };
}

export async function GET(request: Request) {
  const authorization = await authorizeServerRole("manager");
  if (!authorization.ok) return authorization.response;

  const url = new URL(request.url);
  const month = url.searchParams.get("month") ?? new Date().toISOString().slice(0, 7);
  if (!BILLING_MONTH.test(month)) return jsonError("Choose a valid billing month.");

  const admin = authorization.admin;
  const access = await getManagerWorkspaceAccess(admin, authorization.user.id);
  if (access.error) return jsonError(access.error.message, 500);
  if (access.status === "free") {
    return Response.json({
      ok: true,
      month,
      access: {
        status: access.status,
        canWrite: false,
        subscription: null,
        message: managerWriteBlockedMessage("free"),
      },
      properties: [],
      units: [],
      ledger: [],
      issues: [],
      summary: {
        unit_count: 0,
        occupied_count: 0,
        occupancy_percent: 0,
        expected_rent_kes: 0,
        collected_rent_kes: 0,
        arrears_kes: 0,
        open_issues: 0,
      },
    });
  }
  const managerData = await loadManagerUnits(admin, authorization.user.id);
  if (managerData.error || !managerData.properties || !managerData.units) {
    return jsonError(managerData.error?.message || "Manager workspace data could not be loaded.", 500);
  }

  const unitIds = managerData.units.map((unit) => unit.id);
  let ledger: Record<string, unknown>[] = [];
  let issues: Record<string, unknown>[] = [];
  if (unitIds.length > 0) {
    const [ledgerResult, issuesResult] = await Promise.all([
      admin
        .from("unit_monthly_ledger")
        .select("*")
        .in("unit_id", unitIds)
        .eq("billing_month", month)
        .order("unit_id"),
      admin
        .from("unit_issues")
        .select("*")
        .in("unit_id", unitIds)
        .order("created_at", { ascending: false })
        .limit(100),
    ]);
    if (ledgerResult.error) return jsonError(ledgerResult.error.message, 500);
    if (issuesResult.error) return jsonError(issuesResult.error.message, 500);
    ledger = ledgerResult.data ?? [];
    issues = issuesResult.data ?? [];

    for (const issue of issues) {
      for (const column of ["before_photo_url", "after_photo_url"] as const) {
        const path = issue[column];
        if (typeof path !== "string" || !path) continue;
        const { data, error } = await admin.storage
          .from("manager-issue-photos")
          .createSignedUrl(path, 300);
        if (error) return jsonError(error.message, 500);
        issue[`${column}_signed`] = data.signedUrl;
      }
    }
  }

  const propertyMap = new Map(
    managerData.properties.map((property) => [property.id, property])
  );
  const unitMap = new Map(managerData.units.map((unit) => [unit.id, unit]));
  const unitCount = managerData.units.length;
  const occupiedCount = managerData.units.filter(
    (unit) => unit.status === "occupied"
  ).length;
  const summary = {
    unit_count: unitCount,
    occupied_count: occupiedCount,
    occupancy_percent: unitCount
      ? Math.round((occupiedCount / unitCount) * 100)
      : 0,
    expected_rent_kes: ledger.reduce(
      (sum, row) => sum + Number(row.total_due_kes ?? 0),
      0
    ),
    collected_rent_kes: ledger.reduce(
      (sum, row) => sum + Number(row.amount_paid_kes ?? 0),
      0
    ),
    arrears_kes: ledger.reduce(
      (sum, row) => sum + Number(row.balance_kes ?? 0),
      0
    ),
    open_issues: issues.filter((issue) => issue.status !== "resolved").length,
  };

  if (url.searchParams.get("format") === "csv") {
    const rows = [
      [
        "Month",
        "Property",
        "Unit",
        "Tenant",
        "Rent due KES",
        "Water KES",
        "Garbage KES",
        "Other KES",
        "Arrears KES",
        "Total due KES",
        "Paid KES",
        "Balance KES",
        "M-Pesa reference",
      ],
      ...ledger.map((row) => {
        const unit = unitMap.get(String(row.unit_id));
        const property = unit
          ? propertyMap.get(String(unit.manager_property_id))
          : null;
        return [
          month,
          property?.property_name,
          unit?.unit_label,
          unit?.tenant_name,
          row.rent_due_kes,
          row.water_charge_kes,
          row.garbage_fee_kes,
          row.other_charges_kes,
          row.arrears_carried_forward_kes,
          row.total_due_kes,
          row.amount_paid_kes,
          row.balance_kes,
          row.mpesa_ref,
        ];
      }),
    ];
    const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="manager-ledger-${month}.csv"`,
        "Cache-Control": "private, no-store",
      },
    });
  }

  const properties = managerData.properties.map((property) => ({
    ...property,
    caretaker_pin_hash: undefined,
  }));
  const units = managerData.units.map((unit) => ({
    ...unit,
    property_name:
      propertyMap.get(String(unit.manager_property_id))?.property_name ?? "",
    vacancy_flagged_by_caretaker: Boolean(unit.vacancy_flagged_by_caretaker),
  }));

  return Response.json({
    ok: true,
    month,
    access: {
      status: access.status,
      canWrite: access.canWrite,
      subscription: access.subscription,
      message: access.canWrite
        ? null
        : managerWriteBlockedMessage(access.status ?? "free"),
    },
    properties,
    units,
    ledger,
    issues,
    summary,
  });
}

export async function POST(request: Request) {
  const authorization = await authorizeServerRole("manager");
  if (!authorization.ok) return authorization.response;

  let body: Record<string, unknown>;
  try {
    const payload: unknown = await request.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return jsonError("Request body must be an object.");
    }
    body = payload as Record<string, unknown>;
  } catch {
    return jsonError("Invalid JSON request.");
  }

  if (typeof body.action !== "string") return jsonError("Choose a workspace action.");

  const admin = authorization.admin;
  const access = await getManagerWorkspaceAccess(admin, authorization.user.id);
  if (access.error) return jsonError(access.error.message, 500);
  const freeListingActions = new Set([
    "create_building",
    "update_listing_status",
    "update_listing_vacancy",
  ]);
  if (!access.canWrite && !freeListingActions.has(body.action)) {
    return jsonError(
      managerWriteBlockedMessage(access.status ?? "free"),
      403
    );
  }

  if (body.action === "create_property") {
    if (
      typeof body.propertyName !== "string" ||
      !body.propertyName.trim() ||
      typeof body.location !== "string" ||
      !body.location.trim() ||
      typeof body.rentPaymentInstructions !== "string" ||
      !body.rentPaymentInstructions.trim()
    ) {
      return jsonError("Property name, location, and the landlord's payment instructions are required.");
    }
    const { count, error: countError } = await admin
      .from("manager_properties")
      .select("id", { count: "exact", head: true })
      .eq("manager_id", authorization.user.id);
    if (countError) return jsonError(countError.message, 500);
    const limit = access.subscription?.max_properties;
    if (limit !== null && limit !== undefined && (count ?? 0) >= limit) {
      return jsonError(`Your ${access.subscription?.tier} plan allows ${limit} properties.`, 409);
    }

    const propertyCode =
      typeof body.propertyCode === "string" && body.propertyCode.trim()
        ? body.propertyCode.trim().toUpperCase()
        : makePropertyCode();
    if (!/^[A-Z0-9-]{4,16}$/.test(propertyCode)) {
      return jsonError("Property code must be 4–16 letters, numbers, or hyphens.");
    }
    const { data, error } = await admin
      .from("manager_properties")
      .insert({
        manager_id: authorization.user.id,
        property_name: body.propertyName.trim(),
        location: body.location.trim(),
        property_code: propertyCode,
        rent_payment_instructions: body.rentPaymentInstructions.trim(),
        caretaker_name:
          typeof body.caretakerName === "string"
            ? body.caretakerName.trim() || null
            : null,
        caretaker_phone:
          typeof body.caretakerPhone === "string"
            ? body.caretakerPhone.trim() || null
            : null,
      })
      .select("id, property_name, location, property_code, rent_payment_instructions, caretaker_name, caretaker_phone")
      .single();
    if (error || !data) return jsonError(error?.message || "Property could not be created.", 500);
    return Response.json({ ok: true, property: data });
  }

  if (body.action === "update_property") {
    if (
      !isUuid(body.propertyId) ||
      typeof body.propertyName !== "string" ||
      !body.propertyName.trim() ||
      typeof body.location !== "string" ||
      !body.location.trim() ||
      typeof body.rentPaymentInstructions !== "string" ||
      !body.rentPaymentInstructions.trim()
    ) {
      return jsonError("Property details are invalid.");
    }
    const { data, error } = await admin
      .from("manager_properties")
      .update({
        property_name: body.propertyName.trim(),
        location: body.location.trim(),
        rent_payment_instructions: body.rentPaymentInstructions.trim(),
        caretaker_name:
          typeof body.caretakerName === "string"
            ? body.caretakerName.trim() || null
            : null,
        caretaker_phone:
          typeof body.caretakerPhone === "string"
            ? body.caretakerPhone.trim() || null
            : null,
      })
      .eq("id", body.propertyId)
      .eq("manager_id", authorization.user.id)
      .select("id")
      .maybeSingle();
    if (error || !data) return jsonError(error?.message || "Property not found.", error ? 500 : 404);
    return Response.json({ ok: true });
  }

  if (body.action === "create_unit") {
    if (
      !isUuid(body.propertyId) ||
      typeof body.unitLabel !== "string" ||
      !body.unitLabel.trim() ||
      typeof body.unitType !== "string" ||
      !UNIT_TYPES.includes(body.unitType as (typeof UNIT_TYPES)[number])
    ) {
      return jsonError("Unit label, type, and property are required.");
    }
    const { data: property, error: propertyError } = await admin
      .from("manager_properties")
      .select("id")
      .eq("id", body.propertyId)
      .eq("manager_id", authorization.user.id)
      .maybeSingle();
    if (propertyError || !property) {
      return jsonError(propertyError?.message || "Property not found.", propertyError ? 500 : 404);
    }
    const { data: properties, error: propertiesError } = await admin
      .from("manager_properties")
      .select("id")
      .eq("manager_id", authorization.user.id);
    if (propertiesError) return jsonError(propertiesError.message, 500);
    const propertyIds = (properties ?? []).map((row) => row.id);
    let unitCount = 0;
    if (propertyIds.length > 0) {
      const { count, error } = await admin
        .from("property_units")
        .select("id", { count: "exact", head: true })
        .in("manager_property_id", propertyIds);
      if (error) return jsonError(error.message, 500);
      unitCount = count ?? 0;
    }
    if (unitCount >= (access.subscription?.max_units ?? 0)) {
      return jsonError(`Your ${access.subscription?.tier} plan allows ${access.subscription?.max_units ?? 0} units.`, 409);
    }

    const numericFields = [
      ["monthlyRentKes", "monthly_rent_kes"],
      ["depositKes", "deposit_kes"],
      ["garbageFeeKes", "default_garbage_fee_kes"],
      ["waterRateKes", "water_rate_per_unit_kes"],
    ] as const;
    const values: Record<string, number> = {};
    for (const [input, column] of numericFields) {
      const value = Number(body[input] ?? 0);
      if (!Number.isSafeInteger(value) || value < 0) {
        return jsonError(`${input} must be a non-negative whole KES amount.`);
      }
      values[column] = value;
    }
    const { data, error } = await admin
      .from("property_units")
      .insert({
        manager_property_id: body.propertyId,
        unit_label: body.unitLabel.trim(),
        unit_type: body.unitType,
        ...values,
        status: "vacant",
      })
      .select("*")
      .single();
    if (error || !data) return jsonError(error?.message || "Unit could not be added.", 500);
    return Response.json({ ok: true, unit: data });
  }

  if (body.action === "update_unit") {
    if (!isUuid(body.unitId)) return jsonError("Unit reference is invalid.");
    const { data: unit, error: unitError } = await admin
      .from("property_units")
      .select("id, manager_property_id, listing_id")
      .eq("id", body.unitId)
      .maybeSingle();
    if (unitError || !unit) return jsonError(unitError?.message || "Unit not found.", unitError ? 500 : 404);
    const { data: property, error: propertyError } = await admin
      .from("manager_properties")
      .select("id")
      .eq("id", unit.manager_property_id)
      .eq("manager_id", authorization.user.id)
      .maybeSingle();
    if (propertyError || !property) return jsonError(propertyError?.message || "Unit not found.", propertyError ? 500 : 404);

    const update: Record<string, unknown> = {};
    if (typeof body.status === "string") {
      if (!["vacant", "occupied", "notice"].includes(body.status)) {
        return jsonError("Choose a valid unit status.");
      }
      update.status = body.status;
    }
    for (const [input, column] of [
      ["tenantName", "tenant_name"],
      ["tenantPhone", "tenant_phone"],
    ] as const) {
      if (body[input] !== undefined) {
        if (body[input] !== null && typeof body[input] !== "string") {
          return jsonError(`${input} must be text.`);
        }
        update[column] = typeof body[input] === "string" ? body[input].trim() || null : null;
      }
    }
    if (body.moveInDate !== undefined) {
      if (body.moveInDate !== null && (typeof body.moveInDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.moveInDate))) {
        return jsonError("Move-in date must use YYYY-MM-DD.");
      }
      update.move_in_date = body.moveInDate ?? null;
    }
    if (Object.keys(update).length === 0) return jsonError("No unit changes were supplied.");

    const { error } = await admin
      .from("property_units")
      .update(update)
      .eq("id", unit.id);
    if (error) return jsonError(error.message, 500);

    if (
      typeof update.status === "string" &&
      update.status !== "vacant" &&
      unit.listing_id
    ) {
      const { error: listingError } = await admin
        .from("listings")
        .update({ status: "paused", updated_at: new Date().toISOString() })
        .eq("id", unit.listing_id)
        .eq("manager_id", authorization.user.id);
      if (listingError) return jsonError(listingError.message, 500);
    }
    return Response.json({ ok: true });
  }

  if (body.action === "publish_unit") {
    if (!isUuid(body.unitId)) return jsonError("Unit reference is invalid.");
    const { data, error } = await admin.rpc("manager_publish_unit", {
      p_manager_id: authorization.user.id,
      p_unit_id: body.unitId,
    });
    if (error) return jsonError(error.message, 500);
    if (!data?.ok) {
      const messages: Record<string, string> = {
        caretaker_contact_required: "Add a caretaker name and phone to the property before publishing this unit.",
        unit_not_vacant: "Only vacant units can be published.",
        unit_not_owned: "Unit not found.",
        unit_not_found: "Unit not found.",
        linked_listing_unavailable: "The linked listing is unavailable or not owned by this manager.",
      };
      return jsonError(messages[data?.error] ?? "Unit could not be published.", 409);
    }
    return Response.json({ ok: true, listingId: data.listing_id });
  }

  if (body.action === "unpublish_unit") {
    if (!isUuid(body.unitId)) return jsonError("Unit reference is invalid.");
    const { data: unit, error: unitError } = await admin
      .from("property_units")
      .select("id, listing_id, manager_property_id")
      .eq("id", body.unitId)
      .maybeSingle();
    if (unitError || !unit) return jsonError(unitError?.message || "Unit not found.", unitError ? 500 : 404);
    const { data: property, error: propertyError } = await admin
      .from("manager_properties")
      .select("id")
      .eq("id", unit.manager_property_id)
      .eq("manager_id", authorization.user.id)
      .maybeSingle();
    if (propertyError || !property) return jsonError(propertyError?.message || "Unit not found.", propertyError ? 500 : 404);
    if (unit.listing_id) {
      const { error } = await admin
        .from("listings")
        .update({ status: "paused", updated_at: new Date().toISOString() })
        .eq("id", unit.listing_id)
        .eq("manager_id", authorization.user.id);
      if (error) return jsonError(error.message, 500);
    }
    return Response.json({ ok: true });
  }

  if (body.action === "roll_forward") {
    const month =
      typeof body.month === "string" && BILLING_MONTH.test(body.month)
        ? body.month
        : "";
    if (!month) return jsonError("Choose a valid billing month.");
    const previous = previousMonth(month);
    const { properties, units, error: loadError } = await loadManagerUnits(admin, authorization.user.id);
    if (loadError || !properties || !units) return jsonError(loadError?.message || "Portfolio could not be loaded.", 500);
    if (units.length === 0) return Response.json({ ok: true, created: 0 });

    const unitIds = units.map((unit) => unit.id);
    const [priorResult, currentResult] = await Promise.all([
      admin.from("unit_monthly_ledger").select("*").in("unit_id", unitIds).eq("billing_month", previous),
      admin.from("unit_monthly_ledger").select("unit_id").in("unit_id", unitIds).eq("billing_month", month),
    ]);
    if (priorResult.error) return jsonError(priorResult.error.message, 500);
    if (currentResult.error) return jsonError(currentResult.error.message, 500);
    const priorMap = new Map((priorResult.data ?? []).map((row) => [row.unit_id, row]));
    const currentIds = new Set((currentResult.data ?? []).map((row) => row.unit_id));
    const rows = units
      .filter((unit) => !currentIds.has(unit.id))
      .map((unit) => {
        const prior = priorMap.get(unit.id);
        const arrears = Math.max(0, Number(prior?.balance_kes ?? 0));
        const garbage = Number(unit.default_garbage_fee_kes ?? 0);
        const rent = Number(unit.monthly_rent_kes ?? 0);
        return {
          unit_id: unit.id,
          billing_month: month,
          rent_due_kes: rent,
          water_prev_reading: Number(prior?.water_curr_reading ?? 0),
          water_curr_reading: Number(prior?.water_curr_reading ?? 0),
          water_charge_kes: 0,
          garbage_fee_kes: garbage,
          arrears_carried_forward_kes: arrears,
          total_due_kes: rent + garbage + arrears,
          amount_paid_kes: 0,
          balance_kes: rent + garbage + arrears,
          status: "unpaid",
        };
      });
    if (rows.length === 0) return Response.json({ ok: true, created: 0 });
    const { error } = await admin
      .from("unit_monthly_ledger")
      .upsert(rows, { onConflict: "unit_id,billing_month", ignoreDuplicates: true });
    if (error) return jsonError(error.message, 500);
    return Response.json({ ok: true, created: rows.length });
  }

  if (body.action === "update_ledger") {
    if (
      !isUuid(body.ledgerId) ||
      typeof body.waterCurrentReading !== "number" ||
      !Number.isFinite(body.waterCurrentReading) ||
      body.waterCurrentReading < 0 ||
      typeof body.amountPaidKes !== "number" ||
      !Number.isSafeInteger(body.amountPaidKes) ||
      body.amountPaidKes < 0 ||
      (body.mpesaRef !== undefined && body.mpesaRef !== null && typeof body.mpesaRef !== "string") ||
      (body.notes !== undefined && body.notes !== null && typeof body.notes !== "string")
    ) {
      return jsonError("Ledger payment and water reading details are invalid.");
    }
    const { data: ledger, error: ledgerError } = await admin
      .from("unit_monthly_ledger")
      .select("*")
      .eq("id", body.ledgerId)
      .maybeSingle();
    if (ledgerError || !ledger) return jsonError(ledgerError?.message || "Ledger row not found.", ledgerError ? 500 : 404);
    const { data: unit, error: unitError } = await admin
      .from("property_units")
      .select("id, manager_property_id, water_rate_per_unit_kes")
      .eq("id", ledger.unit_id)
      .maybeSingle();
    if (unitError || !unit) return jsonError(unitError?.message || "Unit not found.", unitError ? 500 : 404);
    const { data: property, error: propertyError } = await admin
      .from("manager_properties")
      .select("id")
      .eq("id", unit.manager_property_id)
      .eq("manager_id", authorization.user.id)
      .maybeSingle();
    if (propertyError || !property) return jsonError(propertyError?.message || "Ledger row not found.", propertyError ? 500 : 404);

    const waterCharge = Math.max(
      0,
      Math.round(
        (body.waterCurrentReading - Number(ledger.water_prev_reading)) *
          Number(unit.water_rate_per_unit_kes)
      )
    );
    const totalDue =
      Number(ledger.rent_due_kes) +
      waterCharge +
      Number(ledger.garbage_fee_kes) +
      Number(ledger.other_charges_kes) +
      Number(ledger.arrears_carried_forward_kes);
    const balance = Math.max(0, totalDue - body.amountPaidKes);
    const paid = balance === 0 && totalDue > 0;
    const { error } = await admin
      .from("unit_monthly_ledger")
      .update({
        water_curr_reading: body.waterCurrentReading,
        water_charge_kes: waterCharge,
        total_due_kes: totalDue,
        amount_paid_kes: body.amountPaidKes,
        balance_kes: balance,
        status: paid ? "paid" : body.amountPaidKes > 0 ? "partial" : "unpaid",
        mpesa_ref: typeof body.mpesaRef === "string" ? body.mpesaRef.trim() || null : null,
        notes: typeof body.notes === "string" ? body.notes.trim() || null : null,
        paid_at: paid ? new Date().toISOString() : null,
      })
      .eq("id", ledger.id);
    if (error) return jsonError(error.message, 500);
    return Response.json({ ok: true, totalDueKes: totalDue, balanceKes: balance });
  }

  if (body.action === "set_caretaker_pin" || body.action === "revoke_caretaker_pin") {
    if (!isUuid(body.propertyId)) return jsonError("Property reference is invalid.");
    const { data: property, error: propertyError } = await admin
      .from("manager_properties")
      .select("id, property_code")
      .eq("id", body.propertyId)
      .eq("manager_id", authorization.user.id)
      .maybeSingle();
    if (propertyError || !property) return jsonError(propertyError?.message || "Property not found.", propertyError ? 500 : 404);
    if (body.action === "set_caretaker_pin") {
      if (typeof body.pin !== "string" || !/^\d{4,6}$/.test(body.pin)) {
        return jsonError("Caretaker PIN must contain 4–6 digits.");
      }
      const { error } = await admin
        .from("manager_properties")
        .update({
          caretaker_pin_hash: saltedPinHash(body.pin),
          caretaker_failed_attempts: 0,
          caretaker_locked_until: null,
        })
        .eq("id", property.id);
      if (error) return jsonError(error.message, 500);
      return Response.json({ ok: true, propertyCode: property.property_code });
    }
    const { error } = await admin
      .from("manager_properties")
      .update({
        caretaker_pin_hash: null,
        caretaker_failed_attempts: 0,
        caretaker_locked_until: null,
      })
      .eq("id", property.id);
    if (error) return jsonError(error.message, 500);
    return Response.json({ ok: true });
  }

  if (body.action === "create_building") {
    if (
      typeof body.name !== "string" ||
      !body.name.trim() ||
      typeof body.county !== "string" ||
      !body.county.trim() ||
      typeof body.neighborhood !== "string" ||
      !body.neighborhood.trim()
    ) {
      return jsonError("Building name, county, and neighborhood are required.");
    }
    const { data, error } = await admin
      .from("buildings")
      .insert({
        manager_id: authorization.user.id,
        name: body.name.trim(),
        county: body.county.trim(),
        neighborhood: body.neighborhood.trim(),
        building_code:
          typeof body.buildingCode === "string"
            ? body.buildingCode.trim().toUpperCase() || null
            : null,
        landmark:
          typeof body.landmark === "string" ? body.landmark.trim() || null : null,
      })
      .select("id, building_code, name, county, neighborhood, landmark, is_verified")
      .single();
    if (error || !data) return jsonError(error?.message || "Building could not be created.", 500);
    return Response.json({ ok: true, building: data });
  }

  if (
    body.action === "update_listing_status" ||
    body.action === "update_listing_vacancy"
  ) {
    if (!isUuid(body.listingId)) return jsonError("Listing reference is invalid.");
    const { data: listing, error: listingError } = await admin
      .from("listings")
      .select("id, status, vacant_units")
      .eq("id", body.listingId)
      .eq("manager_id", authorization.user.id)
      .maybeSingle();
    if (listingError || !listing) return jsonError(listingError?.message || "Listing not found.", listingError ? 500 : 404);
    const update =
      body.action === "update_listing_status"
        ? {
            status:
              listing.status === "active" ? "paused" : "active",
            updated_at: new Date().toISOString(),
          }
        : typeof body.vacantUnits === "number" &&
            Number.isSafeInteger(body.vacantUnits) &&
            body.vacantUnits >= 0
          ? {
              vacant_units: body.vacantUnits,
              status: body.vacantUnits === 0 ? "occupied" : "active",
              updated_at: new Date().toISOString(),
            }
          : null;
    if (!update) return jsonError("Vacant unit count must be a non-negative whole number.");
    const { error } = await admin.from("listings").update(update).eq("id", listing.id);
    if (error) return jsonError(error.message, 500);
    return Response.json({ ok: true, listing: { ...listing, ...update } });
  }

  if (body.action === "update_issue") {
    if (
      !isUuid(body.issueId) ||
      !["open", "in_progress", "resolved"].includes(String(body.status)) ||
      !["landlord", "tenant", "shared"].includes(String(body.whoPays)) ||
      typeof body.repairCostKes !== "number" ||
      !Number.isSafeInteger(body.repairCostKes) ||
      body.repairCostKes < 0
    ) {
      return jsonError("Issue status, payment responsibility, or repair cost is invalid.");
    }
    const { data: issue, error: issueError } = await admin
      .from("unit_issues")
      .select("id, unit_id")
      .eq("id", body.issueId)
      .maybeSingle();
    if (issueError || !issue) return jsonError(issueError?.message || "Issue not found.", issueError ? 500 : 404);
    const { data: unit, error: unitError } = await admin
      .from("property_units")
      .select("manager_property_id")
      .eq("id", issue.unit_id)
      .maybeSingle();
    if (unitError || !unit) return jsonError(unitError?.message || "Issue not found.", unitError ? 500 : 404);
    const { data: property, error: propertyError } = await admin
      .from("manager_properties")
      .select("id")
      .eq("id", unit.manager_property_id)
      .eq("manager_id", authorization.user.id)
      .maybeSingle();
    if (propertyError || !property) return jsonError(propertyError?.message || "Issue not found.", propertyError ? 500 : 404);
    const { error } = await admin
      .from("unit_issues")
      .update({
        status: body.status,
        who_pays: body.whoPays,
        repair_cost_kes: body.repairCostKes,
        resolved_at: body.status === "resolved" ? new Date().toISOString() : null,
      })
      .eq("id", issue.id);
    if (error) return jsonError(error.message, 500);
    return Response.json({ ok: true });
  }

  return jsonError("Unsupported manager workspace action.");
}
