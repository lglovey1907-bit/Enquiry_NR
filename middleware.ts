import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Keeps the login session fresh and sends signed-out visitors to the login page.
export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    }
  );

  const { data: { user } } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;

  // One address for every station: old links like /ANVT open the live board at /?st=ANVT.
  const APP_PAGES = new Set(["admin", "auth", "dashboard", "login", "pending", "register", "reset", "staff", "stations"]);
  const seg = path.slice(1);
  if (/^[A-Za-z]{2,5}$/.test(seg) && !APP_PAGES.has(seg.toLowerCase())) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.searchParams.set("st", seg.toUpperCase());
    return NextResponse.redirect(url);
  }

  // Everything, the live board included, needs a signed-in staff account.
  const isPublic = path === "/login" || path === "/register" || path === "/reset" || path.startsWith("/auth/");
  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    if (path !== "/") url.searchParams.set("next", path);
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|ico)$).*)"],
};
