import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Admin sets a new password for a staff member. Caller must be the signed-in admin. */
export async function POST(request: NextRequest) {
  // 1 — The caller must be a signed-in, approved admin.
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { data: me } = await supabase.from("profiles").select("role,status").eq("id", user.id).maybeSingle();
  if (!me || me.role !== "admin" || me.status !== "approved") {
    return NextResponse.json({ error: "Only the admin can reset passwords." }, { status: 403 });
  }

  // 2 — Validate the request.
  let body: { userId?: string; password?: string };
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Bad request." }, { status: 400 }); }
  const userId = (body.userId ?? "").trim();
  const password = body.password ?? "";
  if (!/^[0-9a-fA-F-]{36}$/.test(userId)) return NextResponse.json({ error: "Invalid staff account." }, { status: 400 });
  if (userId === user.id) return NextResponse.json({ error: "Change your own password from the Change password page." }, { status: 400 });
  if (password.length < 8) return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 });

  // 3 — The target must be a real staff profile, not an arbitrary auth user.
  const { data: target } = await supabase.from("profiles").select("id,full_name").eq("id", userId).maybeSingle();
  if (!target) return NextResponse.json({ error: "No such staff account." }, { status: 404 });

  // 4 — Set the password with the service-role Admin API.
  let admin;
  try { admin = createAdmin(); }
  catch { return NextResponse.json({ error: "Password reset isn't configured on the server (missing service-role key)." }, { status: 503 }); }

  const { error } = await admin.auth.admin.updateUserById(userId, { password });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true, name: target.full_name });
}
