"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import StationKeys, { type QuotaRow } from "@/components/StationKeys";

const IST = "Asia/Kolkata";
const when = (s: string | null) => s ? new Date(s).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: IST }) : "–";

/** Admin: every station at a glance, then one section per station for its API keys and quota. */
export default function StationsList() {
  const [rows, setRows] = useState<QuotaRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [en, setEn] = useState("");
  const [hi, setHi] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc("station_quota_overview");
    if (error) setError(error.message);
    else setRows(((data ?? []) as QuotaRow[]).sort((a, b) =>
      (a.code === "NDLS" ? -1 : b.code === "NDLS" ? 1 : 0) || Number(b.in_service) - Number(a.in_service) || a.code.localeCompare(b.code)));
    setLoaded(true);
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  async function setInService(r: QuotaRow, on: boolean) {
    if (!on && !window.confirm(`Take ${r.code} off the sign-up form and the live board? Staff already assigned to ${r.code} keep their accounts but can't open its board until it's back in service.`)) return;
    setBusy(r.code); setMsg(null);
    const { error } = await createClient().from("stations").update({ in_service: on }).eq("code", r.code);
    setBusy(null);
    if (error) { setMsg({ kind: "err", text: error.message }); return; }
    setMsg({ kind: "ok", text: on ? `${r.code} is now on the sign-up form and the live board.` : `${r.code} is out of service.` });
    load();
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const c = code.trim().toUpperCase();
    if (!/^[A-Z]{2,5}$/.test(c)) { setMsg({ kind: "err", text: "Station code must be 2–5 letters, e.g. DLI." }); return; }
    if (c === "NDLS") { setMsg({ kind: "err", text: "New Delhi is already set up." }); return; }
    if (!en.trim()) { setMsg({ kind: "err", text: "Enter the station name in English." }); return; }
    setBusy("add"); setMsg(null);
    const { error } = await createClient().from("stations").insert({ code: c, name_en: en.trim(), name_hi: hi.trim() || null, local_codes: [c] });
    setBusy(null);
    if (error) { setMsg({ kind: "err", text: error.code === "23505" ? `${c} is already added.` : error.message }); return; }
    setCode(""); setEn(""); setHi("");
    setMsg({ kind: "ok", text: `${c} added. Enter its API keys below, then put it in service to offer it on sign-up and the board.` });
    load();
  }

  return (
    <>
      <section className="panel" aria-labelledby="ov-h">
        <h2 id="ov-h">All stations</h2>
        {error && <div className="msg err" role="alert">{error}</div>}
        {msg && <div className={`msg ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"}>{msg.text}</div>}
        {!loaded ? <div className="empty">Loading stations…</div> : (
          <div className="tablewrap">
            <table>
              <thead><tr><th>Station</th><th>On sign-up &amp; board</th><th>Seat checks today</th><th>irctc.dev credits</th><th>Last update</th><th><span className="sr">Links</span></th></tr></thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.code}>
                    <td><b className="num">{r.code}</b> {r.name_en}</td>
                    <td>
                      {r.code === "NDLS" ? <span className="pill approved">always</span> : (
                        <label htmlFor={`is-${r.code}`} style={{ display: "flex", gap: 8, alignItems: "center", width: "auto" }}>
                          <input id={`is-${r.code}`} type="checkbox" style={{ width: "auto" }} checked={r.in_service} disabled={busy === r.code}
                            onChange={e => setInService(r, e.target.checked)} />
                          {r.in_service ? "Yes" : "No"}
                        </label>
                      )}
                    </td>
                    <td className="num">{(r.code === "NDLS" ? r.calls_today.irctcdev ?? 0 : r.calls_today.seat_checks ?? r.calls_today.irctcdev ?? 0).toLocaleString("en-IN")} / {r.seat_daily_budget.toLocaleString("en-IN")}</td>
                    <td className="num">{r.irctc_credits_left.toLocaleString("en-IN")}</td>
                    <td className="num">{when(r.last_sync_at)}</td>
                    <td><div className="actions">
                      <a className="btn sm ghost" href={`#${r.code}`}>Keys &amp; quota</a>
                      {r.code !== "NDLS" && <Link className="btn sm ghost" href={`/stations/${r.code}`}>Board settings</Link>}
                      <Link className="btn sm ghost" href={`/?st=${r.code}`} target="_blank" rel="noopener">Board</Link>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {rows.map(r => <StationKeys key={r.code} row={r} onSaved={load} />)}

      <section className="panel" aria-labelledby="add-h">
        <div>
          <h2 id="add-h">Add a station</h2>
          <p className="lede">Trains, destinations and charting are picked up automatically from the station&apos;s live board once its keys are saved.</p>
        </div>
        <form onSubmit={add} className="row">
          <label htmlFor="sc">Station code<input id="sc" value={code} maxLength={5} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="DLI" /></label>
          <label htmlFor="se">Name (English)<input id="se" value={en} onChange={e => setEn(e.target.value)} placeholder="Delhi Junction" /></label>
          <label htmlFor="sh">Name (Hindi)<input id="sh" lang="hi" value={hi} onChange={e => setHi(e.target.value)} placeholder="दिल्ली जं." /></label>
          <button className="btn" type="submit" disabled={busy === "add"}>{busy === "add" ? "Adding…" : "Add station"}</button>
        </form>
      </section>
    </>
  );
}
