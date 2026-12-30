import { randomUUID } from "node:crypto";
import { authorizeServerRole } from "@/lib/server-authorization";
import {
  isValidIssuePhoto,
  removeManagerIssuePhotos,
  uploadManagerIssuePhoto,
} from "@/lib/manager-issue-photos";
import {
  getManagerWorkspaceAccess,
  managerWriteBlockedMessage,
} from "@/lib/manager-workspace";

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
const WHO_PAYS = ["landlord", "tenant", "shared"];

function failure(error: string, status = 400) {
  return Response.json({ ok: false, error }, { status });
}

export async function POST(request: Request) {
  const authorization = await authorizeServerRole("manager");
  if (!authorization.ok) return authorization.response;

  const access = await getManagerWorkspaceAccess(
    authorization.admin,
    authorization.user.id
  );
  if (access.error) return failure(access.error.message, 500);
  if (!access.canWrite) {
    return failure(managerWriteBlockedMessage(access.status ?? "free"), 403);
  }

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
  const whoPays = form.get("whoPays");
  const repairCostKes = Number(form.get("repairCostKes") ?? 0);
  if (
    typeof unitId !== "string" ||
    typeof category !== "string" ||
    (!ISSUE_CATEGORIES.includes(category) &&
      (category.trim().length < 2 || category.trim().length > 60)) ||
    typeof title !== "string" ||
    !title.trim() ||
    typeof description !== "string" ||
    typeof whoPays !== "string" ||
    !WHO_PAYS.includes(whoPays) ||
    !Number.isSafeInteger(repairCostKes) ||
    repairCostKes < 0
  ) {
    return failure("Issue details are invalid.");
  }

  const beforeValue = form.get("beforePhoto");
  const afterValue = form.get("afterPhoto");
  for (const [label, value] of [
    ["Before", beforeValue],
    ["After", afterValue],
  ] as const) {
    if (value !== null && value !== "" && !isValidIssuePhoto(value)) {
      return failure(`${label} photo must be JPEG, PNG, WebP, or AVIF and no larger than 5 MB.`);
    }
  }

  const { data: unit, error: unitError } = await authorization.admin
    .from("property_units")
    .select("id, manager_property_id")
    .eq("id", unitId)
    .maybeSingle();
  if (unitError || !unit) {
    return failure(unitError?.message || "Unit not found.", unitError ? 500 : 404);
  }
  const { data: property, error: propertyError } = await authorization.admin
    .from("manager_properties")
    .select("id")
    .eq("id", unit.manager_property_id)
    .eq("manager_id", authorization.user.id)
    .maybeSingle();
  if (propertyError || !property) {
    return failure(propertyError?.message || "Unit not found.", propertyError ? 500 : 404);
  }

  const issueId = randomUUID();
  const uploadedPaths: string[] = [];
  const beforePath = isValidIssuePhoto(beforeValue)
    ? await uploadManagerIssuePhoto(
        authorization.admin,
        beforeValue,
        authorization.user.id,
        property.id,
        issueId,
        "before"
      )
    : { path: null, error: null };
  if (beforePath.error) return failure(beforePath.error, 500);
  if (beforePath.path) uploadedPaths.push(beforePath.path);

  const afterPath = isValidIssuePhoto(afterValue)
    ? await uploadManagerIssuePhoto(
        authorization.admin,
        afterValue,
        authorization.user.id,
        property.id,
        issueId,
        "after"
      )
    : { path: null, error: null };
  if (afterPath.error) {
    const cleanupError = await removeManagerIssuePhotos(
      authorization.admin,
      uploadedPaths
    );
    if (cleanupError) {
      console.error("Could not remove a partial manager issue photo upload.", {
        issueId,
        error: cleanupError.message,
      });
    }
    return failure(afterPath.error, 500);
  }
  if (afterPath.path) uploadedPaths.push(afterPath.path);

  const { data: issue, error: insertError } = await authorization.admin
    .from("unit_issues")
    .insert({
      id: issueId,
      unit_id: unit.id,
      category,
      title: title.trim(),
      description: description.trim(),
      who_pays: whoPays,
      repair_cost_kes: repairCostKes,
      status: "open",
      before_photo_url: beforePath.path,
      after_photo_url: afterPath.path,
      reported_by: "manager",
    })
    .select("id")
    .single();
  if (insertError || !issue) {
    const cleanupError = await removeManagerIssuePhotos(
      authorization.admin,
      uploadedPaths
    );
    if (cleanupError) {
      console.error("Could not remove photos for a failed issue insert.", {
        issueId,
        error: cleanupError.message,
      });
    }
    return failure(insertError?.message || "Issue could not be saved.", 500);
  }

  return Response.json({ ok: true, issueId });
}
