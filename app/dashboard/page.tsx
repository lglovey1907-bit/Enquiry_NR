import Link from "next/link";
import Header from "@/components/Header";
import TrainsPanel from "@/components/TrainsPanel";
import DefaultInterval from "@/components/DefaultInterval";
import SyncStatus from "@/components/SyncStatus";
import StationSyncStatus from "@/components/StationSyncStatus";
import { requireApproved } from "@/lib/auth";
import { isNdls, type BoardStation } from "@/lib/stations";

export const dynamic = "force-dynamic";

/** Trains for one station. Staff always get their own station; the admin picks one (?st=ANVT, default NDLS). */
export default async function DashboardPage({ searchParams }: { searchParams: { st?: string } }) {
  const { supabase, profile } = await requireApproved();
  const isAdmin = profile.role === "admin";
  const { data } = await supabase.rpc("my_stations");
  const stations = (data ?? []) as BoardStation[];
  const wanted = (searchParams.st ?? "").toUpperCase();
  const station = isAdmin
    ? stations.find(s => s.code === wanted) ?? stations.find(s => isNdls(s.code)) ?? stations[0]
    : stations.find(s => s.code === profile.station);

  if (!station) {
    return (
      <>
        <Header profile={profile} active="dashboard" />
        <main className="wrap">
          <section className="panel"><div className="msg err" role="status">
            Your account isn&apos;t linked to a station that is in service. Ask the admin to set your station on Staff approvals.
          </div></section>
        </main>
      </>
    );
  }
  const ndls = isNdls(station.code);

  return (
    <>
      <Header profile={profile} active="dashboard" station={station.code} />
      <main className="wrap">
        <div>
          {isAdmin && stations.length > 1 && (
            <nav className="tabs" aria-label="Station" style={{ marginBottom: 12 }}>
              {stations.map(s => (
                <Link key={s.code} href={`/dashboard?st=${s.code}`} aria-current={s.code === station.code ? "page" : undefined}
                  className={s.code === station.code ? "tab on" : "tab"}>{s.code}</Link>
              ))}
            </nav>
          )}
          <h1>{station.code} · trains departing in the next 4 hours</h1>
          <p className="lede">
            Live status of the seat checks behind the {station.code} board. Use Check now for a train passengers are asking
            about, or Hide to take a train off the board.
          </p>
        </div>
        {ndls ? <SyncStatus isAdmin={isAdmin} /> : <StationSyncStatus code={station.code} />}
        {ndls && <DefaultInterval />}
        <TrainsPanel station={station} />
      </main>
    </>
  );
}
