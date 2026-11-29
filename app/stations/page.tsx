import Header from "@/components/Header";
import StationsList from "@/components/StationsList";
import { requireApproved } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function StationsPage() {
  const { profile } = await requireApproved({ admin: true });
  return (
    <>
      <Header profile={profile} active="stations" />
      <main className="wrap">
        <div>
          <h1>Stations &amp; API keys</h1>
          <p className="lede">
            Each station uses its own API keys and its own daily limit, so one station&apos;s usage never takes another&apos;s quota.
            Stations marked &ldquo;on sign-up &amp; board&rdquo; are offered to new staff and appear in the live board&apos;s station list.
          </p>
        </div>
        <StationsList />
      </main>
    </>
  );
}
