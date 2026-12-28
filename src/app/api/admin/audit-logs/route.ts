import { authorizeServerRole } from "@/lib/server-authorization";

function csvCell(value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(request: Request) {
  const authorization = await authorizeServerRole("admin");
  if (!authorization.ok) return authorization.response;
  const searchParams = new URL(request.url).searchParams;
  const csv = searchParams.get("format") === "csv";
  const page = Math.max(1, Number.parseInt(searchParams.get("page") || "1", 10) || 1);
  const pageSize = csv ? 5000 : Math.min(100, Math.max(1, Number.parseInt(searchParams.get("pageSize") || "30", 10) || 30));
  const action = (searchParams.get("action") || "").trim().slice(0, 80);
  let query = authorization.admin
    .from("admin_audit_logs")
    .select("id, actor_id, action, entity_type, entity_id, old_value, new_value, reason, created_at", { count: "exact" })
    .order("created_at", { ascending: false });
  if (action) query = query.ilike("action", `%${action}%`);
  const { data, count, error } = await query.range((page - 1) * pageSize, page * pageSize - 1);
  if (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
  if (csv) {
    const headers = ["created_at", "actor_id", "action", "entity_type", "entity_id", "reason", "old_value", "new_value"];
    const rows = (data ?? []).map((row) =>
      [row.created_at, row.actor_id, row.action, row.entity_type, row.entity_id, row.reason, row.old_value, row.new_value]
        .map(csvCell)
        .join(",")
    );
    return new Response([headers.join(","), ...rows].join("\r\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="propertyaccess-audit-log.csv"',
        "Cache-Control": "private, no-store",
      },
    });
  }
  return Response.json({ ok: true, logs: data ?? [], total: count ?? 0, page, pageSize });
}
