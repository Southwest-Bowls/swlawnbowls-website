-- ============================================================================
-- 0023 (Supabase) -- search the member list by name, so the in-app entry form can PICK players instead of typing them.
-- STATUS: written 2026-12-15, NOT APPLIED. Until it is applied the entry form still works: it falls back to typed names
-- (docs/in-app-entry.md, "Picking players from the member list"). Applying it changes nothing for members by itself,
-- because the entry screens are switched off (ENTRY_ON in assets/app/app.js).
-- Run by hand in the SQL Editor (Giulia), as one file, after 0000 and the member tables (private.members must exist).
-- It does not need 0022.
--
-- What it adds:
--   public.app_member_search(p_q text)   returns a list of display names, nothing else.
--   private.member_search_calls          a tiny counter table for the abuse limit (private schema, not readable by the app).
--
-- What it exposes:
--   * The display name of Southwest Division members (private.members.display_name) and nothing more: never the id,
--     email, phone, club, dues or any other column. A match cannot be traced to anything else.
--   * At most 8 names per call, in alphabetical order.
--   * Only to signed-in people (auth.uid() is not null). Signed-out visitors are refused ('not_allowed'), and the
--     anon role has no right to run it at all.
--   * Only after at least 2 characters (after trimming), so the list cannot be fetched by asking for nothing.
--   * Members who are marked deleted (deleted_at is not null) are never returned.
--   * At most 60 calls per person per minute. The 61st in a minute is refused ('rate_limited'). This stops someone
--     walking through the whole list by script (each call needs a real signed-in account), without getting in the way
--     of a person typing (the form waits a quarter of a second between searches).
--
-- How matching works: the search text is trimmed, squeezed to single spaces, cut to 60 characters, and the characters
-- % _ and \ are treated as plain text (never as wildcards). It is case-insensitive and ignores common accents (both
-- sides are folded with translate(), so no extension is needed). It matches anywhere in display_name, in "first last"
-- and in "last first", so "smith jo" and "jo smi" both find John Smith.
--
-- This is a stand-in for a real member picker only in one respect: guests (other divisions, other countries) are not
-- in the list and type their names. The server accepts any valid name text, so nothing else changes.
--
-- TO UNDO: the drop statements at the bottom (commented out). Nothing else depends on these objects.
-- ============================================================================

create schema if not exists private;

-- ---------- abuse limit: one counter row per person per minute ---------------
create table if not exists private.member_search_calls (
  user_id uuid not null,
  minute  timestamptz not null,
  n       integer not null default 0,
  primary key (user_id, minute)
);
alter table private.member_search_calls enable row level security;      -- no policies: only the function (owner) touches it
revoke all on private.member_search_calls from public, anon, authenticated;

-- ---------- the search --------------------------------------------------------
create or replace function public.app_member_search(p_q text) returns table (display_name text)
language plpgsql security definer set search_path = '' as $$
declare
  uid  uuid := auth.uid();
  q    text;
  pat  text;
  hits integer;
  -- Common accents folded to plain letters (both the search and the names go through this).
  src  constant text := 'àáâãäåāăąçćčďđèéêëēĕėęěìíîïĩīĭįıñńňòóôõöøōŏőŕřśšşťùúûüũūŭůűųýÿžźż';
  dst  constant text := 'aaaaaaaaacccddeeeeeeeeeiiiiiiiiinnnooooooooorrssstuuuuuuuuuuyyzzz';
begin
  if uid is null then raise exception 'not_allowed' using errcode = '42501'; end if;

  q := left(regexp_replace(btrim(coalesce(p_q, '')), '\s+', ' ', 'g'), 60);
  if char_length(q) < 2 then return; end if;                              -- too short: nothing, and it does not count

  insert into private.member_search_calls as c (user_id, minute, n)
    values (uid, date_trunc('minute', now()), 1)
    on conflict (user_id, minute) do update set n = c.n + 1
    returning c.n into hits;
  if hits > 60 then raise exception 'rate_limited' using errcode = '54000'; end if;
  delete from private.member_search_calls where user_id = uid and minute < now() - interval '10 minutes';

  pat := '%' || replace(replace(replace(translate(lower(q), src, dst), '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return query
    select distinct m.display_name
      from private.members m
     where m.deleted_at is null
       and coalesce(btrim(m.display_name), '') <> ''
       and (   translate(lower(m.display_name), src, dst) ilike pat
            or translate(lower(coalesce(m.first_name, '') || ' ' || coalesce(m.last_name, '')), src, dst) ilike pat
            or translate(lower(coalesce(m.last_name, '') || ' ' || coalesce(m.first_name, '')), src, dst) ilike pat)
     order by m.display_name
     limit 8;
end $$;

revoke all on function public.app_member_search(text) from public, anon;
grant execute on function public.app_member_search(text) to authenticated;

-- ---------- TO UNDO (copy out and run only if you really want to remove it) ----------
-- drop function if exists public.app_member_search(text);
-- drop table if exists private.member_search_calls;
