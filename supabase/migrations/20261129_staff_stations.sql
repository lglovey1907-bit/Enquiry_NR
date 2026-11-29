-- Staff belong to one station; everything they can read or change is limited to that station.
-- Safe to apply while the old site is live: NDLS staff keep exactly what they had, and the public (anon)
-- board policies stay until 20261130_board_login_required.sql is applied at go-live.

-- ---- stations offered on sign-up and on the live board -----------------------------------------------
alter table public.stations add column if not exists in_service boolean not null default false;
update public.stations set in_service = true where code in ('ANVT', 'DLI', 'NZM');

/** A station code staff can belong to: NDLS or any row in stations. */
create or replace function private.valid_station(p_code text) returns boolean
language sql stable security definer set search_path = public as $$
  select p_code = 'NDLS' or exists (select 1 from public.stations where code = p_code);
$$;

-- NDLS first, then the stations in service. Signed-in users only.
create or replace view public.board_stations with (security_invoker = true) as
  select 'NDLS'::text as code, 'New Delhi'::text as name_en, 'नई दिल्ली'::text as name_hi,
         'Northern Railway · Delhi Division'::text as zone_division, '{}'::text[] as local_codes, 0 as sort
  union all
  select code, name_en, name_hi, zone_division, local_codes, 1 from public.stations where in_service;
revoke all on public.board_stations from public, anon;
grant select on public.board_stations to authenticated;

-- ---- staff station ------------------------------------------------------------------------------------
alter table public.profiles add column if not exists station text not null default 'NDLS';   -- existing staff → NDLS

create table if not exists public.profile_station_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  old_station text, new_station text not null,
  changed_by uuid references auth.users(id), changed_at timestamptz not null default now()
);
alter table public.profile_station_log enable row level security;
create policy "admin reads station changes" on public.profile_station_log for select to authenticated using (private.is_admin());

create or replace function public.profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare jwt_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if tg_op = 'INSERT' then
    new.email := jwt_email;
    new.station := upper(coalesce(nullif(trim(new.station), ''), 'NDLS'));
    if not private.valid_station(new.station) then raise exception 'Unknown station %', new.station; end if;
    if jwt_email = 'loveyy.cmi@gmail.com' then
      new.role := 'admin'; new.status := 'approved'; new.reviewed_at := now();
    else
      new.role := 'staff'; new.status := 'pending'; new.reviewed_at := null; new.reviewed_by := null;
    end if;
    return new;
  end if;
  new.id := old.id; new.email := old.email; new.created_at := old.created_at;
  if not private.is_admin() then
    new.role := old.role; new.status := old.status; new.station := old.station;
    new.reviewed_at := old.reviewed_at; new.reviewed_by := old.reviewed_by;
  else
    if new.status is distinct from old.status or new.role is distinct from old.role then
      if old.id = auth.uid() then
        new.role := old.role; new.status := old.status;
      else
        new.reviewed_at := now(); new.reviewed_by := auth.uid();
      end if;
    end if;
    if new.station is distinct from old.station then
      new.station := upper(trim(new.station));
      if not private.valid_station(new.station) then raise exception 'Unknown station %', new.station; end if;
      insert into public.profile_station_log (user_id, old_station, new_station, changed_by)
      values (old.id, old.station, new.station, auth.uid());
    end if;
  end if;
  return new;
end $$;

-- ---- who can see which station -------------------------------------------------------------------------
/** The admin sees every station; approved staff only their own. Used by every station-scoped policy. */
create or replace function private.can_see_station(p_code text) returns boolean
language sql stable security definer set search_path = public as $$
  select private.is_admin() or exists (
    select 1 from public.profiles where id = auth.uid() and status = 'approved' and station = p_code);
$$;

/** Stations the signed-in user may open on the live board and the Trains page. */
create or replace function public.my_stations()
returns table (code text, name_en text, name_hi text, zone_division text, local_codes text[])
language sql stable security invoker set search_path = public as $$
  select b.code, b.name_en, b.name_hi, b.zone_division, b.local_codes
    from public.board_stations b
   where private.can_see_station(b.code)
   order by b.sort, b.code;
$$;
revoke all on function public.my_stations() from public, anon;
grant execute on function public.my_stations() to authenticated;

-- NDLS tables (one station): staff of NDLS and the admin.
drop policy if exists "approved staff read trains" on public.trains;
drop policy if exists "approved staff update trains" on public.trains;
create policy "NDLS staff read trains" on public.trains for select to authenticated using (private.can_see_station('NDLS'));
create policy "NDLS staff update trains" on public.trains for update to authenticated
  using (private.can_see_station('NDLS')) with check (private.can_see_station('NDLS'));

drop policy if exists "approved staff read settings" on public.settings;
drop policy if exists "approved staff update settings" on public.settings;
create policy "NDLS staff read settings" on public.settings for select to authenticated using (private.can_see_station('NDLS'));
create policy "NDLS staff update settings" on public.settings for update to authenticated
  using (private.can_see_station('NDLS')) with check (private.can_see_station('NDLS'));

drop policy if exists "approved staff read api usage" on public.api_usage;
create policy "NDLS staff read api usage" on public.api_usage for select to authenticated using (private.can_see_station('NDLS'));

drop policy if exists "approved staff read train list" on public.ndls_trains;
create policy "NDLS staff read train list" on public.ndls_trains for select to authenticated using (private.can_see_station('NDLS'));

-- Other stations: each row carries its station.
drop policy if exists "approved staff read station trains" on public.st_trains;
create policy "station staff read station trains" on public.st_trains for select to authenticated using (private.can_see_station(station));
create policy "station staff update station trains" on public.st_trains for update to authenticated
  using (private.can_see_station(station)) with check (private.can_see_station(station));

drop policy if exists "approved staff read station train info" on public.st_train_info;
create policy "station staff read station train info" on public.st_train_info for select to authenticated using (private.can_see_station(station));

drop policy if exists "approved staff read station usage" on public.st_api_usage;
create policy "station staff read station usage" on public.st_api_usage for select to authenticated using (private.can_see_station(station));

-- Staff may only hide a train, ask for a check now, change its recheck interval or set its platform (same as NDLS).
create or replace function private.st_trains_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare r public.st_trains;
begin
  if auth.uid() is null then return new; end if;   -- sync job
  r := old;
  if old.status in ('removed', 'departed') then raise exception 'This train is no longer on the board'; end if;
  if new.status is distinct from old.status then
    if new.status <> 'removed' then raise exception 'Only removing a train is allowed'; end if;
    r.status := 'removed';
  end if;
  if new.refresh_minutes is distinct from old.refresh_minutes then
    if not private.valid_refresh(new.refresh_minutes) then
      raise exception 'Refresh interval must be 15, 30, 45, 60, 90 or 120 minutes';
    end if;
    r.refresh_minutes := new.refresh_minutes;
    if old.checked_at is not null then
      r.next_check_at := greatest(old.checked_at + make_interval(mins => new.refresh_minutes), now());
    end if;
  end if;
  if new.next_check_at is distinct from old.next_check_at and new.next_check_at <= now() + interval '1 minute' then
    r.next_check_at := now();
  end if;
  if new.platform_override is distinct from old.platform_override then
    if new.platform_override is not null and new.platform_override !~ '^[0-9A-Za-z]{1,4}$' then
      raise exception 'Platform must be 1–4 letters or digits';
    end if;
    r.platform_override := nullif(upper(trim(new.platform_override)), '');
  end if;
  return r;
end $$;
drop trigger if exists st_trains_guard on public.st_trains;
create trigger st_trains_guard before update on public.st_trains for each row execute function private.st_trains_guard();

-- ---- API keys and quota: the main admin only, one section per station (NDLS included) -------------------
alter table private.station_keys drop constraint if exists station_keys_station_fkey;
alter table private.station_keys drop constraint if exists station_keys_station_check;
alter table private.station_keys add constraint station_keys_station_check check (station ~ '^[A-Z]{2,5}$');

create or replace function public.set_station_keys(p_station text, p_railradar text, p_irctcdev text, p_railkit text)
returns void language plpgsql security definer set search_path = public as $$
declare f text := '-';
begin
  if not private.is_admin() then raise exception 'Only the admin can change API keys'; end if;
  if not private.valid_station(p_station) then raise exception 'Unknown station %', p_station; end if;
  insert into private.station_keys (station) values (p_station) on conflict do nothing;
  update private.station_keys set
    railradar = case when nullif(trim(p_railradar), '') is null then railradar when trim(p_railradar) = f then null else trim(p_railradar) end,
    irctcdev  = case when nullif(trim(p_irctcdev), '')  is null then irctcdev  when trim(p_irctcdev)  = f then null else trim(p_irctcdev)  end,
    railkit   = case when nullif(trim(p_railkit), '')   is null then railkit   when trim(p_railkit)   = f then null else trim(p_railkit)   end,
    updated_at = now(), updated_by = auth.uid()
  where station = p_station;
end $$;

create or replace function public.station_key_status(p_station text)
returns table (railradar text, irctcdev text, railkit text, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select case when k.railradar is null then null else '…' || right(k.railradar, 4) end,
         case when k.irctcdev  is null then null else '…' || right(k.irctcdev, 4)  end,
         case when k.railkit   is null then null else '…' || right(k.railkit, 4)   end,
         k.updated_at
    from private.station_keys k where k.station = p_station and private.is_admin();
$$;

/** Daily seat-check limit and irctc.dev credits for one station (NDLS lives in settings). */
create or replace function public.set_station_quota(p_station text, p_daily_budget integer, p_credits integer)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not private.is_admin() then raise exception 'Only the admin can change a station''s quota'; end if;
  if p_daily_budget is null or p_daily_budget < 0 or p_daily_budget > 20000 then raise exception 'Seat checks per day must be 0–20,000'; end if;
  if p_credits is null or p_credits < 0 then raise exception 'Credits can''t be negative'; end if;
  if p_station = 'NDLS' then
    update public.settings set seat_daily_budget = p_daily_budget, irctc_credits_left = p_credits, updated_at = now(), updated_by = auth.uid() where id = 1;
  elsif exists (select 1 from public.stations where code = p_station) then
    update public.stations set seat_daily_budget = p_daily_budget, irctc_credits_left = p_credits where code = p_station;
  else
    raise exception 'Unknown station %', p_station;
  end if;
end $$;

/** One row per station for the API keys page: quota, credits and today's calls. Admin only. */
create or replace function public.station_quota_overview()
returns table (code text, name_en text, in_service boolean, active boolean, seat_daily_budget integer, irctc_credits_left integer,
               calls_today jsonb, last_sync_at timestamptz, last_sync_note text)
language sql stable security definer set search_path = public as $$
  select 'NDLS', 'New Delhi', true, true, s.seat_daily_budget, s.irctc_credits_left,
         coalesce((select jsonb_object_agg(provider, calls) from public.api_usage where day = (now() at time zone 'Asia/Kolkata')::date), '{}'::jsonb),
         s.last_sync_at, s.last_sync_note
    from public.settings s where s.id = 1 and private.is_admin()
  union all
  select st.code, st.name_en, st.in_service, st.active, st.seat_daily_budget, st.irctc_credits_left,
         coalesce((select jsonb_object_agg(provider, calls) from public.st_api_usage u where u.station = st.code and u.day = (now() at time zone 'Asia/Kolkata')::date), '{}'::jsonb),
         st.last_sync_at, st.last_sync_note
    from public.stations st where private.is_admin();
$$;

revoke all on function public.set_station_quota(text, integer, integer) from public, anon;
revoke all on function public.station_quota_overview() from public, anon;
grant execute on function public.set_station_quota(text, integer, integer) to authenticated;
grant execute on function public.station_quota_overview() to authenticated;

-- Main admin only from now on: station admins no longer edit station settings.
drop policy if exists "station admin updates station" on public.stations;
create policy "admin updates station" on public.stations for update to authenticated
  using (private.is_admin()) with check (private.is_admin());

-- Defence in depth for the sync token table (the private schema isn't exposed, but deny by default anyway).
alter table private.app_secret enable row level security;
