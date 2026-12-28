import { authorizeServerRole } from "@/lib/server-authorization";

export async function GET() {
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;
  const { data, error } = await authorization.admin.rpc("admin_revenue_summary");
  if (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
  return Response.json({ ok: true, summary: data });
}
