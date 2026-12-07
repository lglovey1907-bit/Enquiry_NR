"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { Profile } from "@/lib/auth";
import type { BoardStation } from "@/lib/stations";

type Tab = "pending" | "approved" | "closed";
type StationOpt = Pick<BoardStation, "code" | "name_en">;
const when = (s: string | null) => s ? new Date(s).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }) : "–";

export default function AdminPanel({ selfId }: { selfId: string }) {
  const [people, setPeople] = useState<Profile[]>([]);
  const [stations, setStations] = useState<StationOpt[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<Tab>("pending");
  const [filter, setFilter] = useState<string>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [resetFor, setResetFor] = useState<Profile | null>(null);
  const [rpw, setRpw] = useState("");
  const [rpw2, setRpw2] = useState("");
  const [resetBusy, setResetBusy] = useState(false);

  const load = useCallback(async () => {
    const sb = createClient();
    const [{ data, error }, { data: st }] = await Promise.all([
      sb.from("profiles").select("*").order("created_at", { ascending: false }),
      sb.from("board_stations").select("code,name_en").order("sort").order("code"),
    ]);
    if (error) setError(error.message); else setPeople(data as Profile[]);
    setStations((st ?? []) as StationOpt[]);
    setLoaded(true);
  }, []);

  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]);

  async function patch(p: Profile, change: Partial<Pick<Profile, "status" | "station">>, done: string) {
    setBusyId(p.id); setError(""); setOk("");
    const { error } = await createClient().from("profiles").update(change).eq("id", p.id);
    setBusyId(null);
    if (error) { setError(error.message); return; }
    setOk(done);
    load();
  }
  const setStatus = (p: Profile, status: Profile["status"]) =>
    patch(p, { status }, `${p.full_name} is now ${status}.`);
  function setStation(p: Profile, station: string) {
    if (station === p.station) return;
    if (p.status === "approved" &&
        !window.confirm(`Move ${p.full_name} from ${p.station} to ${station}? They will see only ${station}'s board and trains from their next page load.`)) {
      load(); return;
    }
    patch(p, { station }, `${p.full_name} now belongs to ${station}.`);
  }

  function openReset(p: Profile) {
    setResetFor(p); setRpw(""); setRpw2(""); setError(""); setOk("");
  }
  async function doReset(e: React.FormEvent) {
    e.preventDefault();
    if (!resetFor) return;
    setError(""); setOk("");
    if (rpw.length < 8) { setError("Password must be at least 8 characters."); return; }
    if (rpw !== rpw2) { setError("The two passwords don't match."); return; }
    setResetBusy(true);
    const res = await fetch("/api/admin/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: resetFor.id, password: rpw }),
    });
    const j = await res.json().catch(() => ({} as { error?: string }));
    setResetBusy(false);
    if (!res.ok) { setError(j.error ?? "Couldn't reset the password."); return; }
    setOk(`Password reset for ${resetFor.full_name}. Share the new password with them; they can change it from their account.`);
    setResetFor(null); setRpw(""); setRpw2("");
  }

  // Someone registered for a station that's since been taken out of service still shows it.
  const options = useMemo(() => {
    const known = new Set(stations.map(s => s.code));
    const extra = Array.from(new Set(people.map(p => p.station).filter(c => c && !known.has(c)))).map(c => ({ code: c, name_en: "not in service" }));
    return [...stations, ...extra];
  }, [stations, people]);

  const inStation = (p: Profile) => filter === "all" || p.station === filter;
  const groups: Record<Tab, Profile[]> = {
    pending: people.filter(p => p.status === "pending" && inStation(p)),
    approved: people.filter(p => p.status === "approved" && inStation(p)),
    closed: people.filter(p => (p.status === "rejected" || p.status === "disabled") && inStation(p)),
  };
  const shown = groups[tab];

  return (
    <section className="panel">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <div className="tabs" role="group" aria-label="Filter staff">
          <button type="button" aria-pressed={tab === "pending"} onClick={() => setTab("pending")}>Pending <span className="count">{groups.pending.length}</span></button>
          <button type="button" aria-pressed={tab === "approved"} onClick={() => setTab("approved")}>Approved <span className="count">{groups.approved.length}</span></button>
          <button type="button" aria-pressed={tab === "closed"} onClick={() => setTab("closed")}>Rejected / disabled <span className="count">{groups.closed.length}</span></button>
        </div>
        <label htmlFor="stf" style={{ display: "flex", gap: 8, alignItems: "center", width: "auto" }}>
          Station
          <select id="stf" className="sm" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">All stations</option>
            {options.map(s => <option key={s.code} value={s.code}>{s.code}</option>)}
          </select>
        </label>
      </div>
      {error && <div className="msg err" role="alert">{error}</div>}
      {ok && <div className="msg ok" role="status">{ok}</div>}
      {resetFor && (
        <form className="panel" style={{ maxWidth: 440, border: "1px solid var(--rule)" }} onSubmit={doReset}>
          <b>Reset password · {resetFor.full_name}</b>
          <p className="lede">Set a new password for {resetFor.email}. Tell them the new password — they can change it later from their own account.</p>
          <label htmlFor="rpw">New password <span className="hint">At least 8 characters</span>
            <input id="rpw" type="password" autoComplete="new-password" required value={rpw} onChange={e => setRpw(e.target.value)} />
          </label>
          <label htmlFor="rpw2">Confirm new password
            <input id="rpw2" type="password" autoComplete="new-password" required value={rpw2} onChange={e => setRpw2(e.target.value)} />
          </label>
          <div className="actions">
            <button className="btn sm" type="submit" disabled={resetBusy}>{resetBusy ? "Saving…" : "Set password"}</button>
            <button className="btn ghost sm" type="button" disabled={resetBusy} onClick={() => setResetFor(null)}>Cancel</button>
          </div>
        </form>
      )}
      {!loaded ? <div className="empty">Loading staff…</div> : shown.length === 0 ? (
        <div className="empty">
          {tab === "pending" ? "No registrations waiting. New sign-ups appear here." : tab === "approved" ? "No approved staff here yet." : "Nobody rejected or disabled."}
        </div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Name</th><th>HRMS ID</th><th>Email</th><th>Station</th><th>Registered</th><th>Status</th><th><span className="sr">Actions</span></th></tr></thead>
            <tbody>
              {shown.map(p => (
                <tr key={p.id}>
                  <td>{p.full_name}{p.role === "admin" && <> <span className="pill approved">admin</span></>}</td>
                  <td className="num">{p.hrms_id}</td>
                  <td>{p.email}</td>
                  <td>
                    {p.role === "admin" ? <span className="lede">All stations</span> : (
                      <>
                        <label className="sr" htmlFor={`st-${p.id}`}>Station for {p.full_name}</label>
                        <select id={`st-${p.id}`} className="sm" value={p.station} disabled={busyId === p.id}
                          onChange={e => setStation(p, e.target.value)}>
                          {options.map(s => <option key={s.code} value={s.code}>{s.code} · {s.name_en}</option>)}
                        </select>
                      </>
                    )}
                  </td>
                  <td className="num">{when(p.created_at)}</td>
                  <td><span className={`pill ${p.status}`}>{p.status}</span></td>
                  <td>
                    {p.id !== selfId && (
                      <div className="actions">
                        {p.status !== "approved" && (
                          <button className="btn ok sm" type="button" disabled={busyId === p.id} onClick={() => setStatus(p, "approved")}>
                            {p.status === "pending" ? `Approve for ${p.station}` : "Restore"}
                          </button>
                        )}
                        {p.status === "pending" && (
                          <button className="btn no sm" type="button" disabled={busyId === p.id} onClick={() => setStatus(p, "rejected")}>Reject</button>
                        )}
                        {p.status === "approved" && (
                          <button className="btn ghost sm" type="button" disabled={busyId === p.id} onClick={() => openReset(p)}>Reset password</button>
                        )}
                        {p.status === "approved" && (
                          <button className="btn no sm" type="button" disabled={busyId === p.id} onClick={() => setStatus(p, "disabled")}>Disable</button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
