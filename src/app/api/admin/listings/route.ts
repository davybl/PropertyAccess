import { authorizeServerRole } from "@/lib/server-authorization";

export async function GET(request: Request) {
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;

  const searchParams = new URL(request.url).searchParams;
  const page = Math.max(1, Number.parseInt(searchParams.get("page") || "1", 10) || 1);
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(searchParams.get("pageSize") || "40", 10) || 40));
  const search = (searchParams.get("q") || "").trim().slice(0, 80);
  let query = authorization.admin
    .from("listings")
    .select(
      "id, title, unit_tag, category, price_kes, neighborhood, county, status, is_featured, has_3d_tour, created_at",
      { count: "exact" }
    )
    .order("created_at", { ascending: false });
  if (search) query = query.ilike("title", `%${search}%`);

  const { data, count, error } = await query.range((page - 1) * pageSize, page * pageSize - 1);
  if (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
  return Response.json({
    ok: true,
    listings: data ?? [],
    total: count ?? 0,
    page,
    pageSize,
  });
}
