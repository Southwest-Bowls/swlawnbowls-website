-- ============================================================================
-- 0021 (Supabase) -- event_overrides: tournament details that directors change themselves, no deploy needed.
-- STATUS: written 2026-12-11, NOT APPLIED. Nothing in the app reads or writes this table unless the EDIT_ON flag in
-- assets/app/app.js (and OVERRIDES_ON in event.html) is switched to true, so applying this file changes nothing for
-- members by itself. Run by hand in the SQL Editor (Giulia), as one file, after 0007 (it uses is_link_admin()).
--
-- Same pattern as event_links (0007): everyone can READ, only people listed in link_admins can WRITE.
-- The app reads this table at startup and lays it over events-data.json. If the table is missing or the network fails,
-- the app shows events-data.json exactly as before.
--
-- One row per tournament that a director has changed or created:
--   event_id     the tournament id (same id as in events-data.json, or a new one, letters/digits/hyphens)
--   is_new       false = changes to a tournament that is in events-data.json (only the changed boxes are stored)
--                true  = a tournament created by a director (the whole entry is stored here). If a tournament with the
--                        same id ever appears in events-data.json, the file wins and this row is ignored by the app.
--   hidden       only for new tournaments: true = a draft that members cannot see (a copy starts hidden)
--   copied_from  the id this new tournament was copied from, for the record
--   fields       the changed details, as JSON. Only the boxes in the list below are allowed; each has a length limit,
--                no < or > signs and no control characters; flyer links must be https and from an allowed address.
--   updated_at / updated_by   filled in by the database (a director cannot type these): when, and the sign-in email.
--
-- Boxes a director can change (fields):
--   title subtitle date time format formatDetails fee deadline entriesStatus alert alertLabel   (text)
--   contact {name phone email mailTo payableTo}   club {name address phone mapUrl}
--   rules (list of lines)   schedule (list of lines)   flyerUrl (https link)
-- Nothing else (PayPal buttons, entry lists, draw sheets, results) can be changed through this table.
--
-- Privacy: this stores tournament details only. The one piece of personal information is the tournament contact
-- (name, phone, email, postal address) that the Division already publishes on every tournament page. No member data.
--
-- TO UNDO: the drop statements at the bottom of this file (commented out). Nothing else depends on these objects.
-- ============================================================================

-- ---------- small checks used by the table ------------------------------------------------------------------------
-- A piece of text: a string, trimmed, between lo and hi characters, no < > or control characters.
create or replace function public.eo_text(v jsonb, lo integer, hi integer) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(v) = 'string'
     and length(v #>> '{}') between lo and hi
     and (v #>> '{}') = btrim(v #>> '{}')
     and (v #>> '{}') !~ '[<>[:cntrl:]]'
$$;

-- A flyer link: empty, or https from a place the Division already uses.
create or replace function public.eo_flyer_url(v jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(v) = 'string' and length(v #>> '{}') <= 500 and ((v #>> '{}') = '' or (v #>> '{}') ~
    '^https://(drive\.google\.com|docs\.google\.com|www\.swlawnbowls\.org|swlawnbowls\.org|swlawnbowls-website\.vercel\.app|static1\.squarespace\.com)/[^\s<>"''\\]+$')
$$;

-- A group of boxes (contact or club): only the allowed names, each with its own limit.
create or replace function public.eo_group_ok(v jsonb, grp text) returns boolean
language plpgsql immutable set search_path = '' as $$
declare k text; x jsonb; s text;
begin
  if jsonb_typeof(v) <> 'object' then return false; end if;
  for k, x in select * from jsonb_each(v) loop
    if grp = 'contact' then
      if k = 'name' then if not public.eo_text(x, 0, 80) then return false; end if;
      elsif k = 'phone' then if not public.eo_text(x, 0, 30) or (x #>> '{}') !~ '^[0-9+().,x /-]{0,30}$' then return false; end if;
      elsif k = 'email' then
        if not public.eo_text(x, 0, 120) then return false; end if;
        s := x #>> '{}';
        if s <> '' and s !~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$' then return false; end if;
      elsif k = 'mailTo' then if not public.eo_text(x, 0, 200) then return false; end if;
      elsif k = 'payableTo' then if not public.eo_text(x, 0, 80) then return false; end if;
      else return false; end if;
    elsif grp = 'club' then
      if k = 'name' then if not public.eo_text(x, 0, 100) then return false; end if;
      elsif k = 'address' then if not public.eo_text(x, 0, 200) then return false; end if;
      elsif k = 'phone' then if not public.eo_text(x, 0, 30) or (x #>> '{}') !~ '^[0-9+().,x /-]{0,30}$' then return false; end if;
      elsif k = 'mapUrl' then
        if not public.eo_text(x, 0, 500) then return false; end if;
        s := x #>> '{}';
        if s <> '' and s !~ '^https://(www\.google\.com/maps|maps\.google\.com|maps\.app\.goo\.gl|goo\.gl/maps)/[^\s<>"''\\]*$' then return false; end if;
      else return false; end if;
    else return false; end if;
  end loop;
  return true;
end $$;

-- A list of lines (rules or schedule): at most max_items lines, each 1 to max_len characters.
create or replace function public.eo_lines_ok(v jsonb, max_items integer, max_len integer) returns boolean
language plpgsql immutable set search_path = '' as $$
declare x jsonb;
begin
  if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > max_items then return false; end if;
  for x in select * from jsonb_array_elements(v) loop
    if not public.eo_text(x, 1, max_len) then return false; end if;
  end loop;
  return true;
end $$;

-- The whole list of changed boxes: only allowed names, each one valid.
create or replace function public.event_override_ok(f jsonb, p_new boolean) returns boolean
language plpgsql immutable set search_path = '' as $$
declare k text; v jsonb;
begin
  if f is null or jsonb_typeof(f) <> 'object' or length(f::text) > 30000 then return false; end if;
  if p_new and not (f ? 'title') then return false; end if;
  for k, v in select * from jsonb_each(f) loop
    if k = 'title' then if not public.eo_text(v, 3, 120) then return false; end if;
    elsif k = 'subtitle' then if not public.eo_text(v, 0, 160) then return false; end if;
    elsif k = 'date' then if not public.eo_text(v, 0, 120) then return false; end if;
    elsif k = 'time' then if not public.eo_text(v, 0, 120) then return false; end if;
    elsif k = 'formatDetails' then if not public.eo_text(v, 0, 600) then return false; end if;
    elsif k = 'fee' then if not public.eo_text(v, 0, 120) then return false; end if;
    elsif k = 'deadline' then if not public.eo_text(v, 0, 160) then return false; end if;
    elsif k = 'alert' then if not public.eo_text(v, 0, 300) then return false; end if;
    elsif k = 'alertLabel' then if not public.eo_text(v, 0, 40) then return false; end if;
    elsif k = 'format' then if jsonb_typeof(v) <> 'string' or (v #>> '{}') not in ('', 'singles', 'pairs', 'triples', 'fours', 'rinks') then return false; end if;
    elsif k = 'entriesStatus' then if jsonb_typeof(v) <> 'string' or (v #>> '{}') not in ('open', 'closed', 'auto') then return false; end if;
    elsif k = 'flyerUrl' then if not public.eo_flyer_url(v) then return false; end if;
    elsif k = 'contact' then if not public.eo_group_ok(v, 'contact') then return false; end if;
    elsif k = 'club' then if not public.eo_group_ok(v, 'club') then return false; end if;
    elsif k = 'rules' then if not public.eo_lines_ok(v, 40, 400) then return false; end if;
    elsif k = 'schedule' then if not public.eo_lines_ok(v, 30, 200) then return false; end if;
    else return false;   -- any name not in the list above is refused
    end if;
  end loop;
  return true;
end $$;

-- ---------- the table ----------------------------------------------------------------------------------------------
create table if not exists public.event_overrides (
  event_id    text primary key check (event_id ~ '^[a-z0-9-]{3,80}$'),
  is_new      boolean not null default false,
  hidden      boolean not null default false,
  copied_from text check (copied_from is null or copied_from ~ '^[a-z0-9-]{3,80}$'),
  fields      jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  updated_by  text not null default '',
  check (public.event_override_ok(fields, is_new)),
  check (not hidden or is_new),                -- only a new tournament can be a hidden draft
  check (copied_from is null or is_new)
);
alter table public.event_overrides enable row level security;

-- Who and when come from the database, never from the app, and a row cannot turn into a "new" one (or back).
create or replace function public.event_overrides_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := lower(coalesce(auth.jwt() ->> 'email', ''));
  if tg_op = 'UPDATE' and (new.is_new is distinct from old.is_new or new.copied_from is distinct from old.copied_from or new.event_id <> old.event_id) then
    raise exception 'A tournament cannot change what kind of entry it is.';
  end if;
  return new;
end $$;
drop trigger if exists event_overrides_stamp on public.event_overrides;
create trigger event_overrides_stamp before insert or update on public.event_overrides
  for each row execute function public.event_overrides_stamp();

-- Anyone may read the tournaments members can see; directors also read the drafts. Only directors write.
revoke all on public.event_overrides from anon, authenticated;
grant select on public.event_overrides to anon, authenticated;
grant insert, update, delete on public.event_overrides to authenticated;

drop policy if exists "anyone reads event overrides" on public.event_overrides;
create policy "anyone reads event overrides" on public.event_overrides for select to anon, authenticated using (not hidden);
drop policy if exists "directors read drafts" on public.event_overrides;
create policy "directors read drafts" on public.event_overrides for select to authenticated using (public.is_link_admin());
drop policy if exists "directors add event overrides" on public.event_overrides;
create policy "directors add event overrides" on public.event_overrides for insert to authenticated with check (public.is_link_admin());
drop policy if exists "directors change event overrides" on public.event_overrides;
create policy "directors change event overrides" on public.event_overrides for update to authenticated using (public.is_link_admin()) with check (public.is_link_admin());
drop policy if exists "directors remove event overrides" on public.event_overrides;
create policy "directors remove event overrides" on public.event_overrides for delete to authenticated using (public.is_link_admin());

-- Who may edit: the same list as event_links and "Run this event" (table link_admins from 0007). Add a director with:
--   insert into public.link_admins (email) values ('their-sign-in-email');

select (select count(*) from public.link_admins) as directors, (select count(*) from public.event_overrides) as changed_tournaments;

-- ---------- TO UNDO (copy these lines into the SQL Editor; nothing else depends on them) -------------------------------
-- drop table if exists public.event_overrides;
-- drop function if exists public.event_overrides_stamp();
-- drop function if exists public.event_override_ok(jsonb, boolean);
-- drop function if exists public.eo_lines_ok(jsonb, integer, integer);
-- drop function if exists public.eo_group_ok(jsonb, text);
-- drop function if exists public.eo_flyer_url(jsonb);
-- drop function if exists public.eo_text(jsonb, integer, integer);
