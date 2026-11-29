"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

export type QuotaRow = {
  code: string; name_en: string; in_service: boolean; active: boolean; seat_daily_budget: number; irctc_credits_left: number;
  calls_today: Record<string, number>; last_sync_at: string | null; last_sync_note: string | null;
};
type Keys = { railradar: string | null; irctcdev: string | null; railkit: string | null; updated_at: string | null };
type KeyId = "railkit" | "irctcdev" | "railradar";
type Msg = { kind: "ok" | "err"; text: string } | null;

const KEY_INFO: { id: KeyId; name: string; use: string }[] = [
  { id: "railkit", name: "RailKit", use: "NTES live board (train list, delays, platforms) and backup for seats." },
  { id: "irctcdev", name: "irctc.dev", use: "PRS seat availability: the main seat source." },
  { id: "railradar", name: "RailRadar", use: "New trains' halts, and backup for the board and seats." },
];
const IST = "Asia/Kolkata";
const when = (s: string | null) => s ? new Date(s).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: IST }) : "–";
const n = (v: number | undefined) => (v ?? 0).toLocaleString("en-IN");

function Note({ m }: { m: Msg }) {
  return m ? <div className={`msg ${m.kind}`} role={m.kind === "err" ? "alert" : "status"}>{m.text}</div> : null;
}

/** One station's API keys (write-only, last 4 characters shown) and quota (daily seat checks, irctc.dev credits). */
export default function StationKeys({ row, onSaved }: { row: QuotaRow; onSaved: () => void }) {
  const code = row.code;
  const [keys, setKeys] = useState<Keys | null>(null);
  const [newKeys, setNewKeys] = useState<Record<KeyId, string>>({ railkit: "", irctcdev: "", railradar: "" });
  const [budget, setBudget] = useState(row.seat_daily_budget);
  const [credits, setCredits] = useState(row.irctc_credits_left);
  const [busy, setBusy] = useState<"keys" | "quota" | null>(null);
  const [msgKeys, setMsgKeys] = useState<Msg>(null);
  const [msgQuota, setMsgQuota] = useState<Msg>(null);

  const loadKeys = useCallback(async () => {
    const { data } = await createClient().rpc("station_key_status", { p_station: code });
    setKeys(((data as Keys[] | null) ?? [])[0] ?? { railradar: null, irctcdev: null, railkit: null, updated_at: null });
  }, [code]);
  useEffect(() => { loadKeys(); }, [loadKeys]);
  useEffect(() => { setBudget(row.seat_daily_budget); setCredits(row.irctc_credits_left); }, [row.seat_daily_budget, row.irctc_credits_left]);

  async function saveKeys(e: React.FormEvent, clear?: KeyId) {
    e.preventDefault();
    if (clear && !window.confirm(`Remove ${code}'s ${KEY_INFO.find(k => k.id === clear)?.name} key? ${code} stops using that service until a new key is saved.`)) return;
    const v = clear ? { railkit: "", irctcdev: "", railradar: "", [clear]: "-" } : newKeys;
    if (!clear && !v.railkit.trim() && !v.irctcdev.trim() && !v.railradar.trim()) { setMsgKeys({ kind: "err", text: "Paste at least one key to save." }); return; }
    setBusy("keys"); setMsgKeys(null);
    const { error } = await createClient().rpc("set_station_keys", { p_station: code, p_railradar: v.railradar, p_irctcdev: v.irctcdev, p_railkit: v.railkit });
    setBusy(null);
    if (error) { setMsgKeys({ kind: "err", text: error.message }); return; }
    setNewKeys({ railkit: "", irctcdev: "", railradar: "" });
    setMsgKeys({ kind: "ok", text: clear ? "Key removed." : `Keys saved for ${code}. Its next update uses them.` });
    loadKeys(); onSaved();
  }

  async function saveQuota(e: React.FormEvent) {
    e.preventDefault();
    const b = Math.round(budget), c = Math.round(credits);
    if (!(b >= 0 && b <= 20000)) { setMsgQuota({ kind: "err", text: "Seat checks per day must be between 0 and 20,000." }); return; }
    if (!(c >= 0)) { setMsgQuota({ kind: "err", text: "Credits can't be negative." }); return; }
    setBusy("quota"); setMsgQuota(null);
    const { error } = await createClient().rpc("set_station_quota", { p_station: code, p_daily_budget: b, p_credits: c });
    setBusy(null);
    if (error) { setMsgQuota({ kind: "err", text: error.message }); return; }
    setMsgQuota({ kind: "ok", text: `Quota saved for ${code}.` });
    onSaved();
  }

  const seatsToday = code === "NDLS" ? row.calls_today.irctcdev : (row.calls_today.seat_checks ?? row.calls_today.irctcdev);
  const lowCredits = !!keys?.irctcdev && row.irctc_credits_left < 5000;

  return (
    <section className="panel" id={code} aria-labelledby={`sk-${code}`}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap" }}>
        <h2 id={`sk-${code}`}>{code} · {row.name_en}</h2>
        <span className="lede">
          {row.in_service ? <span className="pill approved">on sign-up &amp; board</span> : <span className="pill disabled">not in service</span>}
          {!row.active && <> <span className="pill disabled">updates paused</span></>}
        </span>
      </div>

      <div className="row" style={{ gap: 24, flexWrap: "wrap" }}>
        <span>Seat checks today <b className="num">{n(seatsToday)}</b> of {n(row.seat_daily_budget)}</span>
        <span>irctc.dev credits left <b className="num">{n(row.irctc_credits_left)}</b>{lowCredits && <span className="pill error" style={{ marginLeft: 8 }}>Low</span>}</span>
        <span>RailKit today <b className="num">{n(row.calls_today.railkit)}</b></span>
        <span>RailRadar today <b className="num">{n(row.calls_today.railradar)}</b></span>
        <span>Last update <b className="num">{when(row.last_sync_at)}</b></span>
      </div>

      <form onSubmit={saveQuota} className="row" style={{ gap: 14, alignItems: "flex-end", flexWrap: "wrap" }}>
        <label htmlFor={`qb-${code}`}>Seat checks per day
          <span className="hint">Keeps {code} within its plan.</span>
          <input id={`qb-${code}`} type="number" min={0} max={20000} inputMode="numeric" value={budget} onChange={e => setBudget(Number(e.target.value))} />
        </label>
        <label htmlFor={`qc-${code}`}>irctc.dev credits left
          <span className="hint">Enter the balance after a recharge; it counts down as checks run.</span>
          <input id={`qc-${code}`} type="number" min={0} inputMode="numeric" value={credits} onChange={e => setCredits(Number(e.target.value))} />
        </label>
        <button className="btn" type="submit" disabled={busy === "quota"}>{busy === "quota" ? "Saving…" : "Save quota"}</button>
      </form>
      <Note m={msgQuota} />

      <form onSubmit={e => saveKeys(e)} style={{ display: "grid", gap: 14 }}>
        <p className="lede" style={{ margin: 0 }}>
          {code}&apos;s own keys. They can&apos;t be read back from this page; only the last 4 characters are shown.
          {keys?.updated_at ? ` Last changed ${when(keys.updated_at)}.` : ""}
          {code === "NDLS" ? " Until a key is saved here, NDLS keeps using the keys set in the Supabase function secrets." : ""}
        </p>
        {KEY_INFO.map(k => (
          <div key={k.id} className="row">
            <label htmlFor={`k-${code}-${k.id}`}>
              <span>{k.name} {keys?.[k.id] ? <span className="pill approved">set {keys[k.id]}</span> : <span className="pill pending">not set</span>}</span>
              <span className="hint">{k.use}</span>
              <input id={`k-${code}-${k.id}`} type="password" autoComplete="off" spellCheck={false}
                placeholder={keys?.[k.id] ? "Paste a new key to replace" : "Paste key"}
                value={newKeys[k.id]} onChange={e => setNewKeys(v => ({ ...v, [k.id]: e.target.value }))} />
            </label>
            {keys?.[k.id] && <button type="button" className="btn no sm" disabled={busy === "keys"} onClick={e => saveKeys(e, k.id)}>Remove</button>}
          </div>
        ))}
        <div><button className="btn" type="submit" disabled={busy === "keys" || !keys}>{busy === "keys" ? "Saving…" : `Save ${code} keys`}</button></div>
      </form>
      <Note m={msgKeys} />
      {row.last_sync_note && <p className="lede" style={{ fontSize: ".8rem", wordBreak: "break-word" }}>{row.last_sync_note}</p>}
    </section>
  );
}
