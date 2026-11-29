"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import Board from "@/components/Board";
import { BOARD_STATION_KEY, STATION_PARAM, isNdls, type BoardStation } from "@/lib/stations";

/** The live board at one address for every station.
 *  Opens on a station picker; staff see only their own station, the admin sees all.
 *  ?st=ANVT opens a station directly, and the device remembers its last choice (counter screens). */
export default function LiveBoard({ stations }: { stations: BoardStation[] }) {
  const [code, setCode] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const allowed = useCallback((c: string | null | undefined) => !!c && stations.some(s => s.code === c), [stations]);

  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get(STATION_PARAM)?.toUpperCase();
    let saved: string | null = null;
    try { saved = localStorage.getItem(BOARD_STATION_KEY); } catch { /* storage unavailable */ }
    setCode(allowed(fromUrl) ? fromUrl! : allowed(saved) ? saved : null);
    setReady(true);
  }, [allowed]);

  const choose = useCallback((c: string | null) => {
    setCode(c);
    try { if (c) localStorage.setItem(BOARD_STATION_KEY, c); else localStorage.removeItem(BOARD_STATION_KEY); } catch { /* storage unavailable */ }
    const url = new URL(window.location.href);
    if (c) url.searchParams.set(STATION_PARAM, c); else url.searchParams.delete(STATION_PARAM);
    window.history.replaceState(null, "", url);
  }, []);

  if (!ready) return <div className="b-root" />;

  const current = stations.find(s => s.code === code);
  if (current) {
    return (
      <Board
        key={current.code}
        station={isNdls(current.code) ? undefined : current}
        onChangeStation={stations.length > 1 ? () => choose(null) : undefined}
      />
    );
  }

  return (
    <div className="b-root">
      <section className="b-band b-gut">
        <div className="b-band-in">
          <div>
            <div className="b-zone">Northern Railway · Delhi Division</div>
            <div className="b-hi b-hi-top" lang="hi">करंट बुकिंग में उपलब्ध सीटें</div>
            <h1 className="b-h1">Current Booking Availability</h1>
          </div>
          <div className="b-clockbox"><span className="b-tools"><Link href="/staff" className="b-staff">Staff desk</Link></span></div>
        </div>
      </section>
      <main className="b-main b-gut">
        <div className="b-main-in b-pick">
          {stations.length === 0 ? (
            <div className="b-empty">
              <b lang="hi">कोई स्टेशन उपलब्ध नहीं</b><b>No station assigned</b>
              Your account has no station yet. Ask the admin to assign one on Staff approvals.
            </div>
          ) : (
            <form className="b-pickform" onSubmit={e => {
              e.preventDefault();
              const v = new FormData(e.currentTarget).get("station");
              if (typeof v === "string" && allowed(v)) choose(v);
            }}>
              <label htmlFor="b-st">
                <span lang="hi">स्टेशन चुनें</span> / Select station
              </label>
              <select id="b-st" name="station" defaultValue="" required>
                <option value="" disabled>— Select —</option>
                {stations.map(s => (
                  <option key={s.code} value={s.code}>{s.code} · {s.name_en}{s.name_hi ? ` · ${s.name_hi}` : ""}</option>
                ))}
              </select>
              <button type="submit" className="b-pickgo">Open board</button>
              <p className="b-pickhint">
                {stations.length === 1
                  ? "You can open your station's board. Press Full screen on the board for the counter display."
                  : "This screen remembers the station you open. Use “Change station” on the board to switch."}
              </p>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
