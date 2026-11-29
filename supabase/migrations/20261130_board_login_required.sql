-- GO-LIVE STEP. Apply only when the staff-stations site is deployed to production:
-- the live board then needs a staff sign-in, so the public (anon) read access to trains is removed.
-- Counter screens must be signed in with a staff account of their station before this runs.
drop policy if exists "public board reads live trains" on public.trains;
drop policy if exists "public board reads live station trains" on public.st_trains;
