import { notFound, redirect } from "next/navigation";
import Header from "@/components/Header";
import StationSettings from "@/components/StationSettings";
import { requireApproved } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Board settings for a station other than NDLS (NDLS's are on its Trains page). Admin only. */
export default async function StationPage({ params }: { params: { code: string } }) {
  const code = params.code.toUpperCase();
  if (code === "NDLS") redirect("/stations#NDLS");
  const { supabase, profile } = await requireApproved({ admin: true });
  const { data: st } = await supabase.from("stations").select("code,name_en").eq("code", code).maybeSingle();
  if (!st) notFound();
  return (
    <>
      <Header profile={profile} active="stations" station={code} />
      <main className="wrap">
        <div>
          <h1>{st.code} · {st.name_en}</h1>
          <p className="lede">Board settings and live status for {st.code}. API keys and quota are on <a href={`/stations#${code}`}>Stations &amp; API keys</a>.</p>
        </div>
        <StationSettings code={code} />
      </main>
    </>
  );
}
