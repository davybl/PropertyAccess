import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export async function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === "/api/payments/callback") {
    return NextResponse.next();
  }

  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const path = request.nextUrl.pathname;
  if (user) {
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("is_suspended")
      .eq("id", user.id)
      .maybeSingle();

    if (profileError) {
      console.error("Could not verify account suspension status.", {
        userId: user.id,
        error: profileError.message,
      });
      if (path.startsWith("/api/")) {
        return NextResponse.json(
          { ok: false, error: "Could not verify account status." },
          { status: 500 }
        );
      }
    } else if (profile?.is_suspended) {
      if (path.startsWith("/api/")) {
        return NextResponse.json(
          { ok: false, error: "This account is suspended." },
          { status: 403 }
        );
      }
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      url.searchParams.set("error", "account-suspended");
      return NextResponse.redirect(url);
    }
  }

  if (
    !user &&
    (path.startsWith("/manager") ||
      path.startsWith("/admin") ||
      path.startsWith("/saved") ||
      path.startsWith("/my-unlocks"))
  ) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
