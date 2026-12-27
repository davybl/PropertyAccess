import { authorizeServerRole } from "@/lib/server-authorization";

export async function POST(request: Request) {
  let value: unknown;
  try {
    value = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON request." }, { status: 400 });
  }

  if (!value || typeof value !== "object") {
    return Response.json({ ok: false, error: "Invalid KYC submission." }, { status: 400 });
  }

  const body = value as Record<string, unknown>;
  if (
    typeof body.fullName !== "string" ||
    !body.fullName.trim() ||
    typeof body.phoneNumber !== "string" ||
    !body.phoneNumber.trim() ||
    typeof body.kraPin !== "string" ||
    !body.kraPin.trim() ||
    typeof body.idDocPath !== "string" ||
    typeof body.ownershipDocPath !== "string"
  ) {
    return Response.json({ ok: false, error: "Required KYC details are missing." }, { status: 400 });
  }

  const authorization = await authorizeServerRole("manager");
  if (!authorization.ok) return authorization.response;

  const isOwnedDocumentPath = (path: string) => {
    const segments = path.split("/");
    return (
      path.startsWith(`${authorization.user.id}/`) &&
      segments.every((segment) => segment && segment !== "." && segment !== "..")
    );
  };

  if (
    !isOwnedDocumentPath(body.idDocPath) ||
    !isOwnedDocumentPath(body.ownershipDocPath)
  ) {
    return Response.json(
      { ok: false, error: "KYC documents must belong to your account." },
      { status: 400 }
    );
  }

  const { data: updated, error: updateError } = await authorization.admin
    .from("profiles")
    .update({
      full_name: body.fullName.trim(),
      phone_number: body.phoneNumber.trim(),
      kra_pin: body.kraPin.trim().toUpperCase(),
      id_doc_url: body.idDocPath,
      ownership_doc_url: body.ownershipDocPath,
      kyc_status: "pending",
    })
    .eq("id", authorization.user.id)
    .select("id")
    .maybeSingle();

  if (updateError || !updated) {
    return Response.json(
      { ok: false, error: updateError?.message || "KYC submission could not be saved." },
      { status: 500 }
    );
  }

  return Response.json({ ok: true });
}
