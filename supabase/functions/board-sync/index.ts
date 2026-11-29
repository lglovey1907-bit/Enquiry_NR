// NDLS current-booking board sync. pg_cron ticks every minute; a lock keeps one run at a time (runs last up to ~2 min).
// Data sources:
//   RailKit   — NTES live station board for New Delhi: train list, expected departure, delay, platform, classes.
//               Also the second seat source when irctc.dev fails.
//   irctc.dev — seat availability from PRS (current booking after charting). Limit 10 requests/minute.
//   RailRadar — backup for both, and each new train's halts (fetched once and kept).
// Each run:
//  1. Marks departed trains.
//  2. Every settings.sync_minutes (30 overnight) reads the NTES board (RailRadar's board if RailKit fails).
//  3. Learns halts and classes once for trains it hasn't seen.
//  4. Seats: one full check per train after charting, then rechecks of the destination/class pairs that had seats,
//     within the daily seat budget (settings.seat_daily_budget).
// Failed checks: a timeout / 5xx / 429 from a seat service is retried once at once, then the next source is tried
// (irctc.dev → RailKit → RailRadar). A train whose check still fails is retried automatically every 5 minutes until
// 15 minutes before departure, and last_error records which service failed and how.
import postgres from "npm:postgres@3.4.4";
import { configure as rkConfigure, liveAtStation, getAvailability as rkAvailability } from "npm:railkit@6.0.2";

const RR = "https://api.railradar.in/v1";
const IC = "https://api.irctc.dev";
const WINDOW_H = 4;
const RUN_MAX_MS = 115_000;          // stop starting new requests after this
const IC_GAP_MS = 6_200;             // irctc.dev: 10 requests/minute
const RR_GAP_MS = 2_100;             // RailRadar: 30 requests/minute
const RK_GAP_MS = 1_100;             // RailKit: 600 per 10 minutes
const RR_DAILY_CAP = 300;            // RailRadar is backup only
const RK_DAILY_CAP = 300;            // RailKit Advance: 10,000 a month (board + seat backup)
const RETRY_MIN = 5;                 // a failed train is checked again after this many minutes
const RESERVED = /\b(1A|2A|3A|3E|SL|CC|EC|EA|2S|FC)\b/;
const SKIP_TYPES = /(EMU|MEMU|DEMU|PASSENGER|LOCAL|SUBURBAN)/i;
const CLASS_ORDER = ["1A", "2A", "3A", "3E", "SL", "EA", "EC", "CC", "2S"];
// Delhi-area stations: seats to these are never checked or shown (passengers there don't need current booking).
const LOCAL = new Set(["NZM", "DLI", "DSA", "DEC", "DEE", "DKZ", "DSJ", "ANVT", "SSB", "SBB", "GZB", "FDB", "FDN", "BVH",
                       "GGN", "OKA", "TKD", "NNO", "ADRS", "NUR", "NDLS"]);
const MON: Record<string, number> = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };

type Json = Record<string, any>;
type Entry = { no: string; name: string | null; type: string; jd: string; startDate: string | null; depAt: string; expAt: string;
               delay: number | null; platform: string | null; classes: string[] | null; note: string | null; cancelled: boolean; departed: boolean };
type Seat = { status: number; n: number | null; chart: boolean | null; err?: string };

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const addDays = (ymd: string, n: number) => { const d = new Date(ymd + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const title = (s: string) => s.toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase()).replace(/\bJn\b\.?/i, "Jn");
const istYmd = (t = Date.now()) => new Date(t + 330 * 60000).toISOString().slice(0, 10);
const at = (ymd: string, hm: string) => new Date(`${ymd}T${hm}:00+05:30`).getTime();
const iso = (t: number) => new Date(t).toISOString();
const retryable = (status: number) => status === 0 || status === 429 || status >= 500;
const errText = (body: Json | null) => String(body?.message ?? body?.error ?? body?.detail ?? "").replace(/\s+/g, " ").slice(0, 80);

function classesFrom(layout: string | undefined): string[] {
  const found = new Set<string>();
  for (const tok of (layout ?? "").split("-")) {
    const m = tok.trim().toUpperCase().match(/^([A-Z]+)\d+$/);
    if (!m) continue;
    const map: Record<string, string[]> = { H: ["1A"], HA: ["1A", "2A"], A: ["2A"], B: ["3A"], G: ["3A"], M: ["3E"], S: ["SL"], C: ["CC"], J: ["CC"], E: ["EC"], EA: ["EA"], D: ["2S"] };
    (map[m[1]] ?? []).forEach(c => found.add(c));
  }
  return CLASS_ORDER.filter(c => found.has(c));
}
const classesFromList = (s: string | undefined) => CLASS_ORDER.filter(c => (s ?? "").split(/[,\s]+/).includes(c));

/** Seat count from one status string. chart: true = current booking, false = chart not prepared, null = unknown. */
function readStatus(raw: unknown, seatsField?: unknown): { n: number | null; chart: boolean | null } {
  const st = String(raw ?? "").toUpperCase().trim();
  if (!st) return { n: null, chart: null };
  if (/^CURR[_ ]?AVBL/.test(st)) return { n: Number(st.match(/(\d+)\s*$/)?.[1]) || Number(seatsField) || 0, chart: true };
  if (/^(AVAILABLE|AVL|RAC|GNWL|RLWL|PQWL|RSWL|TQWL|NPWL|WL)/.test(st)) return { n: null, chart: false };
  if (/(REGRET|NOT AVAILABLE|CHART PREPARED|TRAIN DEPARTED|NO MORE BOOKING)/.test(st)) return { n: 0, chart: true };
  return { n: null, chart: null };                                         // unrecognised: treat as no answer
}

/** Seat count from a list of {date, status}. */
function readSeats(days: Json[] | undefined, jd: string): { n: number | null; chart: boolean | null } {
  const dmy = jd.split("-").reverse().join("-");
  const list = days ?? [];
  const day = list.find((x: Json) => [x.date, x.rawDate, x.journeyDate].some(d => d === jd || d === dmy)) ?? (list.length === 1 ? list[0] : null);
  if (!day) return { n: null, chart: null };
  // RailKit gives several fields (status "WAITLIST", rawStatus "NOT AVAILABLE", availabilityText ...): a current-booking
  // figure in any of them wins; otherwise a pre-chart word (WAITLIST/AVAILABLE/RAC) means the chart isn't prepared yet.
  const fields = [day.rawStatus, day.status, day.availabilityText, day.availability].filter(v => v != null && v !== "");
  for (const f of fields) { const v = readStatus(f, day.availableSeats); if (v.chart === true && v.n !== null && /CURR/i.test(String(f))) return v; }
  if (fields.some(f => /^(WAITLIST|WAITING|AVAILABLE|AVL|RAC|GNWL|RLWL|PQWL|RSWL|TQWL|NPWL|WL)/i.test(String(f).trim()))) return { n: null, chart: false };
  for (const f of fields) { const v = readStatus(f, day.availableSeats); if (v.n !== null || v.chart !== null) return v; }
  return { n: null, chart: null };
}

/** One NTES board row (RailKit) → Entry. */
function fromRailKit(e: Json, now: number): Entry | null {
  const sch = String(e.departure?.scheduled ?? "").slice(0, 5);
  if (!/^\d{2}:\d{2}$/.test(sch)) return null;                              // terminates here
  // Journey date at NDLS: the date (yesterday/today/tomorrow) that puts the scheduled time nearest to now.
  const today = istYmd(now);
  const jd = [addDays(today, -1), today, addDays(today, 1)]
    .sort((a, b) => Math.abs(at(a, sch) - now) - Math.abs(at(b, sch) - now))[0];
  const depT = at(jd, sch);
  let expT = depT;
  const act = String(e.departure?.actual ?? "").replace("*", "").slice(0, 5);
  if (/^\d{2}:\d{2}$/.test(act)) {
    expT = at(jd, act);
    if (expT < depT - 6 * 3600e3) expT += 24 * 3600e3;                     // ran past midnight
    if (expT < depT) expT = depT;                                          // never earlier than scheduled
  }
  const m = String(e.runDate ?? "").match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  const startDate = m ? `${m[3]}-${String(MON[m[2]] ?? 1).padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
  const isSource = String(e.arrival?.actual ?? "").toUpperCase().startsWith("SRC") || e.source === "NDLS";
  const delay = Math.round((expT - depT) / 60000);
  return {
    no: String(e.trainNo), name: e.trainName ? title(String(e.trainName)) : null, type: String(e.trainType ?? ""),
    jd, startDate, depAt: iso(depT), expAt: iso(expT), delay, platform: e.platform ? String(e.platform) : null,
    classes: e.classes ? classesFromList(String(e.classes)) : null,
    note: isSource ? (delay > 0 ? "Rescheduled" : "Yet to start") : "On the way",
    cancelled: !!e.cancelled && String(e.cancelled).toLowerCase() !== "false", departed: false,
  };
}

/** One RailRadar board row → Entry (backup). */
function fromRailRadar(e: Json): Entry | null {
  const tr = e.train ?? {}, st = e.stop ?? {}, lv = e.live ?? {};
  if (!tr.number || !st.departure || !lv.startDate) return null;
  const jd = addDays(lv.startDate, (Number(st.day) || 1) - 1);
  const depT = at(jd, st.departure);
  const expT = Math.max(depT, lv.expectedDepartureTime ? new Date(lv.expectedDepartureTime).getTime() : depT);
  return {
    no: String(tr.number), name: tr.name ?? null, type: String(tr.type ?? ""), jd, startDate: lv.startDate,
    depAt: iso(depT), expAt: iso(expT), delay: typeof lv.delayMinutes === "number" ? Math.max(0, lv.delayMinutes) : null,
    platform: st.platform ?? null, classes: null,
    note: lv.type === "at-station" ? "At New Delhi" : lv.type === "not-started" ? "Yet to start" : lv.type === "upcoming" ? "On the way" : null,
    cancelled: false, departed: lv.type === "departed",
  };
}

Deno.serve(async (req) => {
  const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });
  const [tok] = await sql`select value from private.app_secret where name = 'sync_token'`;
  if (!tok || req.headers.get("x-sync-token") !== tok.value) { await sql.end(); return new Response("forbidden", { status: 403 }); }
  const [lock] = await sql`update public.settings set sync_lock_until = now() + interval '3 minutes'
                           where id = 1 and (sync_lock_until is null or sync_lock_until < now()) returning id`;
  if (!lock) { await sql.end(); return Response.json({ ok: true, skipped: "busy" }); }

  // NDLS keys from Stations & API keys (private.station_keys); each falls back to the function secret until it's saved there.
  const [dbk] = await sql`select railradar, irctcdev, railkit from private.station_keys where station = 'NDLS'`.catch(() => [null]);
  const rrKey = dbk?.railradar || Deno.env.get("RAILRADAR_API_KEY"), icKey = dbk?.irctcdev || Deno.env.get("IRCTCDEV_API_KEY"),
        rkKey = dbk?.railkit || Deno.env.get("RAILKIT_API_KEY");
  if (rkKey) rkConfigure(rkKey);
  const t0 = Date.now(), now = Date.now();
  const log: string[] = [];
  const used = { rr: 0, ic: 0, rk: 0 };
  let icLast = 0, rrLast = 0, rkLast = 0, icBlocked = !icKey, rrBlocked = !rrKey, rkBlocked = !rkKey, rkSample = "";

  const [s] = await sql`select default_refresh_minutes, board_fetched_at, sync_minutes, seat_daily_budget, irctc_credits_left from public.settings where id = 1`;
  const usage = Object.fromEntries((await sql`select provider, calls from public.api_usage where day = (now() at time zone 'Asia/Kolkata')::date`)
    .map(r => [r.provider, Number(r.calls)]));
  const [rrMonth] = await sql`select month_remaining from public.api_usage where provider = 'railradar' and month_remaining is not null order by day desc limit 1`;
  const minsNow = Math.floor(((now + 330 * 60000) % 86400000) / 60000);
  // irctc.dev credits cap only irctc.dev; RailKit and RailRadar keep working when they run out.
  const seatAllow = s?.seat_daily_budget ?? 3000;
  const seatPaced = Math.floor(seatAllow * Math.min(1, Math.max(0.05, (minsNow - 240) / (20 * 60))));
  const seatToday = () => (usage.irctcdev ?? 0) + used.ic + (usage.railradar_seats ?? 0) + (usage.railkit_seats ?? 0);
  const icCredits = () => (s?.irctc_credits_left ?? 0) - used.ic;
  const rrToday = () => (usage.railradar ?? 0) + used.rr;
  const rkToday = () => (usage.railkit ?? 0) + (usage.railkit_seats ?? 0) + used.rk;
  const icOk = () => !icBlocked && icCredits() > 0;
  const rkOk = () => !rkBlocked && rkToday() < RK_DAILY_CAP;
  const rrOk = () => !rrBlocked && rrToday() < RR_DAILY_CAP && (rrMonth?.month_remaining ?? 1000) - used.rr > 300;
  const anySeatSource = () => icOk() || rkOk() || rrOk();
  const time = () => Date.now() - t0 < RUN_MAX_MS;

  async function count(provider: string, lim: number | null = null, rem: number | null = null) {
    await sql`select private.count_provider_call(${provider}, 1, ${lim}, ${rem})`;
  }
  async function rr(path: string): Promise<{ status: number; body: Json | null }> {
    const wait = rrLast + RR_GAP_MS - Date.now(); if (wait > 0) await sleep(wait);
    rrLast = Date.now(); used.rr++;
    try {
      const r = await fetch(RR + path, { headers: { Authorization: `Bearer ${rrKey}`, Accept: "application/json" } });
      const lim = Number(r.headers.get("x-ratelimit-limit-month")) || null;
      const rem = r.headers.has("x-ratelimit-remaining-month") ? Number(r.headers.get("x-ratelimit-remaining-month")) : null;
      await count("railradar", lim, rem);
      if (r.status === 429) rrBlocked = true;
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch { await count("railradar"); return { status: 0, body: null }; }
  }
  async function ic(path: string): Promise<{ status: number; body: Json | null }> {
    const wait = icLast + IC_GAP_MS - Date.now(); if (wait > 0) await sleep(wait);
    icLast = Date.now(); used.ic++;
    try {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 20_000);
      const r = await fetch(IC + path, { headers: { "x-api-key": icKey!, accept: "application/json" }, signal: ctl.signal });
      clearTimeout(tm);
      await count("irctcdev");
      if (r.status === 401 || r.status === 402 || r.status === 403) icBlocked = true;
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch { await count("irctcdev"); return { status: 0, body: null }; }
  }
  async function rkSeats(no: string, jd: string, dest: string, cls: string): Promise<Seat> {
    const wait = rkLast + RK_GAP_MS - Date.now(); if (wait > 0) await sleep(wait);
    rkLast = Date.now(); used.rk++;
    try {
      const dmy = jd.split("-").reverse().join("-");
      const res: Json = await rkAvailability(no, "NDLS", dest, dmy, cls, "GN");
      await count("railkit_seats");
      const code = Number(res?.statusCode) || (res?.success ? 200 : 0);
      if (code === 429 || /usage limit/i.test(String(res?.error ?? ""))) rkBlocked = true;
      if (!res?.success) return { status: code || 0, n: null, chart: null, err: `railkit ${code || "error"} ${errText(res)}`.trim() };
      const r = readSeats(res?.data?.availability, jd);
      if (!rkSample) rkSample = JSON.stringify((res?.data?.availability ?? [])[0] ?? {}).slice(0, 120);
      return { status: 200, ...r, ...(r.n === null && r.chart === null ? { err: "railkit: unreadable answer" } : {}) };
    } catch (e) { await count("railkit_seats"); return { status: 0, n: null, chart: null, err: `railkit ${String(e).slice(0, 60)}` }; }
  }
  /** Seats for one destination/class: irctc.dev (retried once on timeout/5xx/429), then RailKit, then RailRadar. */
  async function seatsFor(no: string, jd: string, dest: string, cls: string): Promise<Seat> {
    const errs: string[] = [];
    if (icOk()) {
      const dmy = jd.split("-").reverse().join("-");
      const path = `/api/v1/trains/${no}/availability?from=NDLS&to=${dest}&date=${dmy}&class=${cls}&quota=GN`;
      let r = await ic(path);
      if (retryable(r.status) && time()) r = await ic(path);
      if (r.status === 200 && r.body?.success !== false) {
        const v = readSeats(r.body?.availability, jd);
        if (v.n !== null || v.chart !== null) return { status: 200, ...v };
        errs.push("irctc.dev: unreadable answer");
      } else if (r.status === 404) return { status: 404, n: null, chart: null };
      else errs.push(`irctc.dev ${r.status || "timeout"}${errText(r.body) ? " " + errText(r.body) : ""}`);
    }
    if (rkOk() && time()) {
      const r = await rkSeats(no, jd, dest, cls);
      if (r.n !== null || r.chart !== null) return r;
      if (r.err) errs.push(r.err);
    }
    if (rrOk() && time()) {
      const { status, body } = await rr(`/trains/${no}/seats?from=NDLS&to=${dest}&date=${jd}&class=${cls}&quota=GN`);
      if (status === 200) { const v = readSeats(body?.data?.calendar, jd); if (v.n !== null || v.chart !== null) return { status, ...v }; }
      errs.push(`railradar ${status || "timeout"}`);
    }
    return { status: 0, n: null, chart: null, err: errs.join("; ") || "no seat service available" };
  }
  const canSeat = () => time() && seatToday() < seatAllow && anySeatSource();
  const canRecheck = () => time() && seatToday() < seatPaced && anySeatSource();

  try {
    // ---- 1. departed -----------------------------------------------------------------------------
    await sql`update public.trains set status = 'departed'
               where status in ('queued','active','error') and coalesce(expected_dep_at, dep_at) <= now()`;

    // ---- 2. live board ---------------------------------------------------------------------------
    const night = minsNow < 300;
    const boardEvery = night ? 30 : Math.max(10, s?.sync_minutes ?? 15);
    const boardDue = !s?.board_fetched_at || Date.now() - new Date(s.board_fetched_at).getTime() > (boardEvery - 1) * 60000;
    if (boardDue) {
      let entries: Entry[] = [], source = "";
      if (rkKey && (usage.railkit ?? 0) < RK_DAILY_CAP) {
        try {
          used.rk++;
          const res: Json = await liveAtStation("NDLS", WINDOW_H as 4);
          await count("railkit");
          const list: Json[] = res?.data?.trains ?? [];
          if (res?.success && list.length >= 5) { entries = list.map(e => fromRailKit(e, now)).filter((e): e is Entry => !!e); source = "ntes"; }
        } catch (e) { log.push(`railkit failed: ${String(e).slice(0, 80)}`); }
      }
      if (!source && rrOk()) {
        const { status, body } = await rr(`/stations/NDLS/live?hours=${WINDOW_H}`);
        const list: Json[] = body?.data?.trains ?? [];
        if (status === 200 && list.length >= 5) { entries = list.map(fromRailRadar).filter((e): e is Entry => !!e); source = "railradar"; }
      }
      if (source) {
        await sql`update public.settings set board_fetched_at = now(), board_source = ${source} where id = 1`;
        const known = new Map((await sql`select train_no, classes, schedule_at from public.ndls_trains`).map(r => [r.train_no, r]));
        const seen: string[] = [], left: string[] = [], cancelled: string[] = [];
        for (const e of entries) {
          const key = `${e.no}|${e.jd}`;
          if (e.departed) { left.push(key); continue; }
          if (e.cancelled) { cancelled.push(key); continue; }
          if (e.classes && !e.classes.length) continue;                     // unreserved (NTES lists only GEN)
          if (!e.classes && !known.has(e.no) && SKIP_TYPES.test(e.type)) continue;
          if (new Date(e.depAt).getTime() > now + WINDOW_H * 3600e3) continue;
          if (!known.has(e.no)) {
            // New train: halts from RailRadar's schedule, once.
            if (!rrOk() || !time()) continue;
            const sc = await rr(`/trains/${e.no}`);
            const route: Json[] = sc.body?.data?.route ?? [];
            const i = route.findIndex(x => x.station?.code === "NDLS");
            if (i < 0) continue;
            const halts = route.slice(i + 1).filter(x => x.isHalt && x.station?.code);
            const cls = e.classes?.length ? e.classes : classesFrom(route[i].coachPosition ?? route.find(x => x.coachPosition)?.coachPosition);
            if (!halts.length || !cls.length) continue;
            const codes = halts.map(x => x.station.code);
            const names = Object.fromEntries(halts.map(x => [x.station.code, title(x.station.name ?? x.station.code)]));
            await sql`insert into public.ndls_trains (train_no, train_name, category, origin_code, destination_code, destination,
                        ndls_departure, runs_on, days_codes, stop_codes, classes, stop_names, schedule_at, source, display_name)
                      values (${e.no}, ${sc.body?.data?.trainName ?? sc.body?.data?.train?.name ?? sc.body?.data?.name ?? e.name ?? e.no}, ${i === 0 ? "Originating" : "Passing"}, ${route[0]?.station?.code ?? null},
                        ${codes[codes.length - 1]}, ${names[codes[codes.length - 1]] ?? null},
                        ${e.depAt.slice(11, 16)}, 'RailRadar', '{}', ${codes}, ${cls}, ${sql.json(names)}, now(), 'railradar',
                        ${sc.body?.data?.trainName ?? sc.body?.data?.train?.name ?? sc.body?.data?.name ?? null})
                      on conflict (train_no) do nothing`;
            known.set(e.no, { train_no: e.no, classes: cls, schedule_at: new Date() });
          } else if (e.classes?.length) {
            const k = known.get(e.no);
            if (!k.classes?.length || k.classes.join() !== e.classes.join())
              await sql`update public.ndls_trains set classes = ${e.classes} where train_no = ${e.no}`;
          }
          await sql`insert into public.trains (train_no, journey_date, start_date, train_name, dep_at, refresh_minutes, status, next_check_at, added_at,
                                               expected_dep_at, delay_min, running_note, running_checked_at, platform)
                    values (${e.no}, ${e.jd}, ${e.startDate},
                            coalesce((select n.display_name from public.ndls_trains n where n.train_no = ${e.no}), ${e.name}), ${e.depAt}, ${s?.default_refresh_minutes ?? 30}, 'queued', now(), now(),
                            ${e.expAt}, ${e.delay}, ${e.note}, now(), ${e.platform})
                    on conflict (train_no, journey_date) do update set
                      train_name = coalesce((select n.display_name from public.ndls_trains n where n.train_no = excluded.train_no),
                                            public.trains.train_name, excluded.train_name),
                      start_date = coalesce(excluded.start_date, public.trains.start_date),
                      dep_at = excluded.dep_at, expected_dep_at = excluded.expected_dep_at,
                      delay_min = excluded.delay_min, running_note = excluded.running_note,
                      status = case when public.trains.status = 'departed' and excluded.expected_dep_at > now()
                                    then case when public.trains.checked_at is null then 'queued' else 'active' end
                                    else public.trains.status end,
                      running_checked_at = now(), platform = coalesce(excluded.platform, public.trains.platform)`;
          seen.push(key);
        }
        if (left.length) await sql`update public.trains set status = 'departed', running_note = 'Departed'
                                   where status in ('queued','active','error') and (train_no || '|' || journey_date::text) = any(${left})`;
        if (cancelled.length) await sql`update public.trains set status = 'removed', last_error = 'Cancelled (NTES)'
                                   where status in ('queued','active','error') and (train_no || '|' || journey_date::text) = any(${cancelled})`;
        let gone: Json[] = [], dep: Json[] = [];
        if (seen.length >= 3) {
          // Not on the board though due within 3 hours: not running today.
          gone = await sql`update public.trains set status = 'removed', last_error = 'Not on the NDLS live board: not running today'
                           where status in ('queued','active','error')
                             and dep_at between now() + interval '20 minutes' and now() + interval '3 hours'
                             and not ((train_no || '|' || journey_date::text) = any(${seen})) returning train_no`;
          // NTES keeps a delayed train on the board until it leaves, so a train past its scheduled time that has
          // dropped off has departed. (RailRadar drops delayed trains early, so only trust this with NTES.)
          if (source === "ntes")
            dep = await sql`update public.trains set status = 'departed', running_note = 'Departed'
                            where status in ('queued','active','error') and dep_at < now()
                              and not ((train_no || '|' || journey_date::text) = any(${seen})) returning train_no`;
        }
        log.push(`board ${source} ${entries.length}, ${seen.length} reserved` +
                 (gone.length ? `, not running: ${gone.map(g => g.train_no).join(" ")}` : "") +
                 (dep.length ? `, left: ${dep.map(g => g.train_no).join(" ")}` : "") +
                 (cancelled.length ? `, cancelled: ${cancelled.length}` : ""));
      } else {
        log.push("board failed");
        await sql`select private.autofill_board(${WINDOW_H})`;
      }
    }

    // ---- 2b. clean display names (NTES gives short ones like "Tkj Sgnr Exp") -----------------------
    const [nm] = await sql`select names_at, (select count(*) from public.trains t join public.ndls_trains n using (train_no)
                             where t.status in ('queued','active','error') and n.display_name is null)::int missing
                           from public.settings where id = 1`;
    if (nm?.missing > 0 && rrOk() && time() && (!nm.names_at || Date.now() - new Date(nm.names_at).getTime() > 60 * 60000)) {
      await sql`update public.settings set names_at = now() where id = 1`;
      const { status, body } = await rr(`/stations/NDLS/live?hours=${WINDOW_H}`);
      const pairs = (status === 200 ? (body?.data?.trains ?? []) : [])
        .map((x: Json) => [String(x.train?.number ?? ""), String(x.train?.name ?? "")]).filter(([a, b]: string[]) => a && b);
      for (const [no, name] of pairs) {
        await sql`update public.ndls_trains set display_name = ${name} where train_no = ${no} and display_name is null`;
        await sql`update public.trains set train_name = ${name} where train_no = ${no} and status in ('queued','active','error')
                  and exists (select 1 from public.ndls_trains n where n.train_no = ${no} and n.display_name = ${name})`;
      }
    }

    // ---- 3. halts and classes for trains added from the timetable list ---------------------------
    const needSched = await sql`select distinct n.train_no from public.trains t join public.ndls_trains n using (train_no)
                                where t.status in ('queued','active','error') and n.schedule_at is null
                                  and t.dep_at <= now() + interval '4 hours' order by 1 limit 4`;
    for (const r of needSched) {
      if (!rrOk() || !time()) break;
      const sc = await rr(`/trains/${r.train_no}`);
      const route: Json[] = sc.body?.data?.route ?? [];
      const i = route.findIndex(x => x.station?.code === "NDLS");
      const cls = classesFrom((i >= 0 ? route[i].coachPosition : null) ?? route.find(x => x.coachPosition)?.coachPosition);
      const names = Object.fromEntries(route.slice(Math.max(0, i + 1)).filter(x => x.station?.code)
        .map(x => [x.station.code, title(x.station.name ?? x.station.code)]));
      await sql`update public.ndls_trains set classes = coalesce(classes, ${cls.length ? cls : null}), stop_names = ${sql.json(names)}, schedule_at = now()
                where train_no = ${r.train_no}`;
    }

    // ---- 4. seats --------------------------------------------------------------------------------
    const due = await sql`select t.id, t.train_no, t.journey_date::text jd, t.stops, n.stop_codes, n.classes, n.stop_names,
                                 coalesce(t.refresh_minutes, ${s?.default_refresh_minutes ?? 30}) every,
                                 (t.chart_ready is true and jsonb_array_length(coalesce(t.stops, '[]'::jsonb)) > 0) recheck,
                                 case when t.checked_at is null or t.chart_ready is not true then 0
                                      when jsonb_array_length(coalesce(t.stops, '[]'::jsonb)) > 0 then 1 else 2 end prio
                          from public.trains t join public.ndls_trains n using (train_no)
                          where t.status in ('queued','active','error')
                            and t.next_check_at <= now() + interval '1 minute'
                            and coalesce(t.expected_dep_at, t.dep_at) > now() + interval '15 minutes'
                            and t.dep_at <= now() + interval '4 hours'
                          order by prio, coalesce(t.expected_dep_at, t.dep_at)
                          limit 12`;
    let full = 0, re = 0, failedTrains = 0;
    for (const t of due) {
      const names: Json = t.stop_names ?? {};
      if (t.recheck) {
        if (!canRecheck()) break;
        const old: Json[] = (t.stops ?? []).filter((st: Json) => !LOCAL.has(st.code));
        const pairs: [string, string][] = [];
        old.forEach(st => Object.entries(st.seats ?? {}).forEach(([c, n]) => { if (Number(n) > 0) pairs.push([st.code, c]); }));
        if (!pairs.length) {                                                // only Delhi-area seats were left: full check next
          await sql`update public.trains set stops = '[]'::jsonb, next_check_at = now() where id = ${t.id}`;
          continue;
        }
        const upd: Record<string, Record<string, number>> = {};
        let ok = 0, lastErr = "";
        for (const [dest, c] of pairs.slice(0, 6)) {
          if (!canRecheck()) break;
          const r = await seatsFor(t.train_no, t.jd, dest, c);
          if (r.n === null) { if (r.err) lastErr = r.err; continue; }
          (upd[dest] ??= {})[c] = r.n; ok++;
        }
        if (!ok) {                                                          // keep the last seats shown; retry soon
          await sql`update public.trains set next_check_at = now() + make_interval(mins => ${RETRY_MIN}),
                      last_error = ${lastErr ? `Recheck failed (${lastErr.slice(0, 150)}); retrying automatically` : null}
                    where id = ${t.id}`;
          continue;
        }
        const stops = old.map(st => {
          const seats: Record<string, number> = { ...(st.seats ?? {}), ...(upd[st.code] ?? {}) };
          Object.keys(seats).forEach(c => { if (!(seats[c] > 0)) delete seats[c]; });
          return { code: st.code, name: st.name ?? names[st.code] ?? st.code, seats };
        }).filter(st => Object.keys(st.seats).length);
        await sql`update public.trains set stops = ${sql.json(stops)}, checked_at = now(), status = 'active', last_error = null,
                    next_check_at = now() + make_interval(mins => ${t.every}) where id = ${t.id}`;
        re++;
        log.push(`${t.train_no} re: ${stops.map(st => st.code + " " + Object.entries(st.seats).map(([c, n]) => c + n).join(",")).join(" ") || "sold out"}`);
        continue;
      }

      const cls: string[] = t.classes?.length ? t.classes : ["SL", "3A", "2A", "CC"];
      const codes: string[] = (t.stop_codes ?? []).filter((c: string) => !LOCAL.has(c));
      if (!codes.length) {
        await sql`update public.trains set status = 'removed', last_error = 'Only Delhi-area stops' where id = ${t.id}`;
        continue;
      }
      const final = codes[codes.length - 1];
      // Final destination for every class first; then, only for classes with no seats to the final
      // destination, the first halt and the middle halt.
      const extra = [codes[0], codes[Math.floor((codes.length - 1) / 2)]].filter((c, i, a) => c !== final && a.indexOf(c) === i);
      const plan: [string, string][] = [];
      cls.forEach(c => plan.push([final, c]));
      extra.forEach(d => cls.forEach(c => plan.push([d, c])));
      // A full check needs time for its requests at 10/minute; leave it for the next run if this one can't finish.
      const gate = t.prio === 2 ? canRecheck : canSeat;
      if (!gate() || seatAllow - seatToday() < Math.min(cls.length, 3) || (icOk() && RUN_MAX_MS - (Date.now() - t0) < Math.min(plan.length, 10) * IC_GAP_MS * 0.6)) break;
      const seats: Record<string, Record<string, number>> = {};
      let chart: boolean | null = null, failed = 0, missing = 0, asked = 0, lastErr = "";
      for (const [dest, c] of plan.slice(0, 10)) {
        if (!gate()) break;
        if (dest !== final && (seats[final]?.[c] ?? 0) > 0) continue;
        const r = await seatsFor(t.train_no, t.jd, dest, c);
        asked++;
        if (r.status === 404) { missing++; if (missing >= 2 && !Object.keys(seats).length) break; continue; }
        if (r.n === null && r.chart === null) {
          failed++; if (r.err) lastErr = r.err;
          // Every source failing twice in a row with nothing found: stop now instead of spending credits on the rest.
          if (failed >= 2 && chart === null && !Object.keys(seats).length) break;
          continue;
        }
        if (r.chart === false) { chart = false; break; }
        if (r.n === null) continue;
        chart = true;
        (seats[dest] ??= {})[c] = r.n;
      }
      if (chart === false) {
        await sql`update public.trains set chart_ready = false, stops = '[]'::jsonb, checked_at = now(), status = 'active',
                    last_error = null, next_check_at = now() + interval '20 minutes' where id = ${t.id}`;
      } else if (Object.keys(seats).length || (chart === true && !failed)) {
        const stops = codes.filter(c => seats[c])
          .map(c => ({ code: c, name: names[c] ?? c, seats: Object.fromEntries(Object.entries(seats[c]).filter(([, n]) => n > 0)) }))
          .filter(st => Object.keys(st.seats).length);
        await sql`update public.trains set stops = ${sql.json(stops)}, chart_ready = true, checked_at = now(), status = 'active',
                    last_error = null,
                    next_check_at = now() + make_interval(mins => ${t.every})
                  where id = ${t.id}`;
      } else if (missing && missing === asked) {
        await sql`update public.trains set status = 'removed', last_error = 'No seat data for this train' where id = ${t.id}`;
      } else if (asked === 0) {
        continue;                                                           // nothing sent; try next run
      } else {
        failedTrains++;
        await sql`update public.trains set status = 'error', next_check_at = now() + make_interval(mins => ${RETRY_MIN}),
                    last_error = ${`Check failed (${(lastErr || "check interrupted").slice(0, 150)}); retrying automatically`}
                  where id = ${t.id}`;
        log.push(`${t.train_no} failed: ${(lastErr || "interrupted").slice(0, 120)}`);
        continue;
      }
      full++;
      log.push(`${t.train_no}: ${chart === false ? "chart not prepared" : Object.entries(seats).map(([d, v]) => d + " " + Object.entries(v).filter(([, n]) => n > 0).map(([c, n]) => c + n).join(",")).join(" ")}`);
    }
    log.push(`full ${full}, re ${re}, failed ${failedTrains} · calls irctc.dev ${used.ic}, railkit ${used.rk}, railradar ${used.rr}` +
             ` · seats today ${seatToday()}/${seatAllow} (paced ${seatPaced}), irctc credits ${icCredits()}` +
             (icBlocked && icKey ? " · irctc.dev refused the key" : "") +
             (rkSample ? ` · railkit sample ${rkSample}` : ""));
  } catch (e) {
    log.push(`error: ${String(e).slice(0, 200)}`);
  }
  // Keep the last informative note: skip overwriting it with an idle run's.
  const note = log.join(" · ").slice(0, 1000);
  const idle = !used.ic && !used.rk && !used.rr;
  if (idle) await sql`update public.settings set last_sync_at = now(), sync_lock_until = null where id = 1`;
  else await sql`update public.settings set last_sync_note = ${note}, last_sync_at = now(), sync_lock_until = null where id = 1`;
  await sql.end();
  return Response.json({ ok: true, used, note });
});
