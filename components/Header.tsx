import Link from "next/link";
import type { Profile } from "@/lib/auth";

/** `station`: the station whose pages are open (Live board and Trains follow it). */
export default function Header({ profile, active, station }: {
  profile: Profile | null; active?: "dashboard" | "admin" | "stations"; station?: string;
}) {
  const approved = profile?.status === "approved";
  const isAdmin = approved && profile.role === "admin";
  const st = station ?? (approved && !isAdmin ? profile.station : undefined);
  return (
    <header className="band">
      <div className="band-in">
        <div className="brand">
          <small>Northern Railway · Delhi Division</small>
          <b>NR Enquiry Desk</b>
        </div>
        <nav className="nav" aria-label="Main">
          {profile && <span className="who">{profile.full_name} · {profile.hrms_id}{approved && !isAdmin ? ` · ${profile.station}` : ""}</span>}
          {approved && (
            <Link href={st ? `/?st=${st}` : "/"} target="_blank" rel="noopener">{st ? `Live board · ${st}` : "Live board"}</Link>
          )}
          {approved && (
            <Link href={st ? `/dashboard?st=${st}` : "/dashboard"} className={active === "dashboard" ? "active" : ""}>{st ? `${st} trains` : "Trains"}</Link>
          )}
          {isAdmin && <Link href="/admin" className={active === "admin" ? "active" : ""}>Staff approvals</Link>}
          {isAdmin && <Link href="/stations" className={active === "stations" ? "active" : ""}>Stations &amp; API keys</Link>}
          {approved && <Link href="/account">Change password</Link>}
          <form action="/auth/signout" method="post" style={{ display: "contents" }}>
            <button type="submit">Sign out</button>
          </form>
        </nav>
      </div>
    </header>
  );
}
