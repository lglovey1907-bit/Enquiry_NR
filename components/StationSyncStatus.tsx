"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

type St = { code: string; active: boolean; sync_minutes: number; seat_daily_budget: number; irctc_credits_left: number;
            board_source: string | null; last_sync_at: string | null; last_sync_note: string | null };
type Usage = { provider: string; calls: number; month_remaining: number | null };
const IST = "Asia/Kolkata";
const hhmm = (s: string | null) => s ? new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: IST }).format(new Date(s)) : "–";

/** Update health for a station other than NDLS (its own keys, budget and usage). */
export default function StationSyncStatus({ code }: { code: string }) {
  const [s, setS] = useState<St | null>(null);
  const [u, setU] = useState<Usage[]>([]);
  useEffect(() => {
    const load = async () => {
      const sb = createClient();
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: IST }).format(new Date());
      const [{ data: st }, { data: us }] = await Promise.all([
        sb.from("stations").select("code,active,sync_minutes,seat_daily_budget,irctc_credits_left,board_source,last_sync_at,last_sync_note").eq("code", code).maybeSingle(),
        sb.from("st_api_usage").select("provider,calls,month_remaining").eq("station", code).eq("day", today),
      ]);
      setS(st as St | null); setU((us ?? []) as Usage[]);
    };
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [code]);

  const of = (p: string) => u.find(x => x.provider === p);
  const stale = !s?.last_sync_at || Date.now() - new Date(s.last_sync_at).getTime() > ((s?.sync_minutes ?? 15) * 2 + 10) * 60000;
  return (
    <section className="panel" aria-labelledby="ssync-h">
      <div>
        <h2 id="ssync-h">Automatic updates · {code}</h2>
        <p className="lede">{code} uses its own API keys and daily limit, so its usage never affects another station.</p>
      </div>
      {s && !s.active && <div className="msg err" role="status">Updates for {code} are paused by the admin.</div>}
      <div className="row" style={{ gap: 24, flexWrap: "wrap" }}>
        <span>Last update <b className="num">{hhmm(s?.last_sync_at ?? null)}</b>{s?.active && stale && <span className="pill error" style={{ marginLeft: 8 }}>Delayed</span>}</span>
        <span>Running times from <b>{s?.board_source === "railradar" ? "RailRadar (backup)" : s?.board_source === "ntes" ? "NTES" : "–"}</b></span>
        <span>Seat checks today <b className="num">{(of("seat_checks")?.calls ?? of("irctcdev")?.calls ?? 0).toLocaleString("en-IN")}</b> of {(s?.seat_daily_budget ?? 0).toLocaleString("en-IN")}</span>
        <span>irctc.dev credits left <b className="num">{s?.irctc_credits_left?.toLocaleString("en-IN") ?? "–"}</b></span>
        <span>RailKit today <b className="num">{of("railkit")?.calls ?? 0}</b></span>
        <span>RailRadar today <b className="num">{of("railradar")?.calls ?? 0}</b></span>
      </div>
      {s?.last_sync_note && <p className="lede" style={{ fontSize: ".8rem", wordBreak: "break-word" }}>{s.last_sync_note}</p>}
    </section>
  );
}
