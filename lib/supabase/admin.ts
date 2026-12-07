import { createClient as createServiceClient } from "@supabase/supabase-js";

/**
 * Supabase client with the service-role key. SERVER ONLY — never import this
 * into a client component. Bypasses RLS, so every caller must authorise first.
 * Needs the SUPABASE_SERVICE_ROLE_KEY env var (set it in Vercel, not committed).
 */
export function createAdmin() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return createServiceClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
