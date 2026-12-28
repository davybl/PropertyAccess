import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

type AuthorizedServerRole = "admin" | "manager" | "tenant";

export async function authorizeServerRole(role: AuthorizedServerRole) {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      ok: false as const,
      response: Response.json(
        { ok: false, error: "Authentication required." },
        { status: 401 }
      ),
    };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role, is_suspended")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    return {
      ok: false as const,
      response: Response.json(
        { ok: false, error: "Could not verify account role." },
        { status: 500 }
      ),
    };
  }

  if (profile?.is_suspended) {
    return {
      ok: false as const,
      response: Response.json(
        { ok: false, error: "This account is suspended." },
        { status: 403 }
      ),
    };
  }

  if (profile?.role !== role) {
    return {
      ok: false as const,
      response: Response.json(
        { ok: false, error: `${role[0].toUpperCase()}${role.slice(1)} access required.` },
        { status: 403 }
      ),
    };
  }

  return {
    ok: true as const,
    user,
    admin: createAdminClient(),
  };
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value
    )
  );
}
