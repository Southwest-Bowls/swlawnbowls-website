-- ============================================================================
-- 0020 (Supabase) -- skip score entry: team numbers, game reports, and the director's fixes.
-- STATUS: written 2026-12-11, NOT APPLIED. Nothing in the app calls these tables unless the SCORE_ON flag in
-- assets/app/app.js is switched to true, so applying this file changes nothing for members by itself.
-- Run by hand in the SQL Editor (Giulia), as one file. The number 0020 leaves room for 0016 to 0019 (alerts work).
--
-- What it adds (all in schema public, row-level security ON in this same file):
--   score_events       one row per tournament that uses score entry: open or closed, how many teams and games,
--                      and the short list of kinds of match (for example Triples, Singles, Rinks). Directors write it.
--                      A "game" can hold several matches: each is a (game number, kind of match) pair, so Game 1 = Triples
--                      + Singles and Game 3 = Pairs A + Pairs B are just different kinds of match under one game number.
--   score_teams        the team number each signed-in skip typed for themselves, once per tournament (and a name).
--   score_reports      one row per skip per match: "my team, their team, my score, their score".
--   score_resolutions  the score the director chose when the two skips disagreed.
--   score_results      one row per SETTLED match with an explicit winner (or a tie). Filled by triggers only; directors
--                      read it. A later "write to the sheet / mark the knockout winners" step reads this table.
--   score_codes        the short tournament code a skip WITHOUT an account types in. Directors only. Can be rotated or off.
--   score_guests       a skip without an account: a random device key (stored as a hash), their team number and name.
--   score_guest_log    a short-lived log used only to rate-limit the no-account path (cleared after a day).
--   score_counterparts(p_event)      a skip sees the OTHER skip's report only for games they have reported themselves.
--   score_my_resolutions(p_event)    a skip sees the director's choice for their own games only.
--   score_guest_state / score_guest_join / score_guest_report   the no-account path (callable while signed out; every call
--                      needs a valid, switched-on tournament code and is rate-limited inside the function).
--   score_set_code / score_forget_guests   director-only: rotate or switch off the code, remove guest names after the event.
--
-- Who can do what:
--   a signed-in skip   write and read only their OWN team number and reports (reporter_id = their sign-in), only while
--                      the tournament is open, only with the team number they gave, only for a game number and a kind of
--                      match the director set up. They never read other people's reports directly.
--   a skip with no account  can do nothing directly (no table is open to the signed-out role). Through the three guest
--                      functions they can, with the tournament code: give a team number and a name, send their own
--                      reports, and read back their own reports and the matching other skip's numbers (same rule as above).
--   a director         (public.is_link_admin(), from 0007: the same check as "Run this event") reads every report, team
--                      number and guest name for the tournament, removes a bad report or claim, sets up the tournament,
--                      rotates the code, and resolves red games.
--   nobody signed out  nothing at all, apart from the guest functions above.
--
-- Nothing is confirmed by one person alone: a game turns green only when TWO reports (one from each team) agree.
-- Once a match is settled (green, or settled by the director) skips can no longer add, change or withdraw reports for it;
-- only a director can change it (choose a new score, or remove a report, which opens the match again).
--
-- Names: a skip's display name is kept only for the tournament day. A signed-in member's name comes from their verified
-- membership record automatically (nothing to type); a visitor types one. score_clear_expired_names() blanks every name not
-- used since the most recent 6 am California time, so a name lasts until the morning after it was last used. It runs
-- whenever any report is written and whenever a director opens the board (and can also be scheduled, see the CHECK notes).
-- Scores, team numbers, results and winners stay.
--
-- Deleting an account: score_teams rows go with the account; score_reports keep the scores and team numbers but the
-- link to the person is cleared (reporter_id becomes null). The scores are the tournament record; the person is not.
-- Guests: score_forget_guests(event) clears guest names and device keys after the tournament.
--
-- TO UNDO: the drop statements at the bottom of this file (commented out). Nothing else depends on these objects.
-- ============================================================================

-- ---------- tournaments that use score entry --------------------------------
create table if not exists public.score_events (
  event_id    text primary key check (event_id ~ '^[a-z0-9-]{3,80}$'),
  open        boolean not null default false,
  teams       integer not null default 16 check (teams between 2 and 60),
  games       integer not null default 4 check (games between 1 and 12),
  match_types text[] not null default '{}'
              check (coalesce(array_length(match_types, 1), 0) <= 8 and length(array_to_string(match_types, '|')) <= 200),
  updated_at  timestamptz not null default now()
);
alter table public.score_events enable row level security;

-- ---------- each skip's own team number -------------------------------------
create table if not exists public.score_teams (
  event_id    text not null references public.score_events (event_id) on delete cascade,
  reporter_id uuid not null references auth.users (id) on delete cascade,
  team_id     text not null check (team_id ~ '^[1-9][0-9]{0,2}[A-Z]?$'),
  reporter_name text not null default '' check (length(reporter_name) <= 40),   -- from the member's record; shown to the director only; cleared the morning after the tournament day
  last_seen   timestamptz not null default now(),                               -- last time this skip used score entry (decides when the name is cleared)
  updated_at  timestamptz not null default now(),
  primary key (event_id, reporter_id)
);
alter table public.score_teams enable row level security;
create index if not exists score_teams_event_idx on public.score_teams (event_id, team_id);

-- ---------- one report per skip per game ------------------------------------
create table if not exists public.score_reports (
  id            bigint generated always as identity primary key,
  event_id      text not null references public.score_events (event_id) on delete cascade,
  reporter_id   uuid references auth.users (id) on delete set null,
  guest_key     text check (guest_key is null or guest_key ~ '^[0-9a-f]{64}$'),   -- hash of a no-account skip's device key
  game_no       integer not null check (game_no between 1 and 12),
  match_type    text not null default '' check (length(match_type) <= 30),
  team_id       text not null check (team_id ~ '^[1-9][0-9]{0,2}[A-Z]?$'),
  opp_id        text not null check (opp_id ~ '^[1-9][0-9]{0,2}[A-Z]?$'),
  score_for     integer not null check (score_for between 0 and 99),
  score_against integer not null check (score_against between 0 and 99),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (team_id <> opp_id),
  check (reporter_id is null or guest_key is null),
  unique (event_id, game_no, match_type, reporter_id)   -- sending the same game again edits the earlier report
);
create unique index if not exists score_reports_guest_once on public.score_reports (event_id, game_no, match_type, guest_key) where guest_key is not null;
alter table public.score_reports enable row level security;
create index if not exists score_reports_event_idx on public.score_reports (event_id, game_no, match_type);

-- ---------- the director's choice for a red game ----------------------------
create table if not exists public.score_resolutions (
  event_id    text not null references public.score_events (event_id) on delete cascade,
  game_no     integer not null check (game_no between 1 and 12),
  match_type  text not null default '' check (length(match_type) <= 30),
  team_a      text not null check (team_a ~ '^[1-9][0-9]{0,2}[A-Z]?$'),
  team_b      text not null check (team_b ~ '^[1-9][0-9]{0,2}[A-Z]?$'),
  score_a     integer not null check (score_a between 0 and 99),
  score_b     integer not null check (score_b between 0 and 99),
  resolved_by uuid references auth.users (id) on delete set null,
  resolved_at timestamptz not null default now(),
  check (team_a <> team_b),
  primary key (event_id, game_no, match_type, team_a, team_b)
);
alter table public.score_resolutions enable row level security;

-- ---------- tournament code for skips without an account --------------------
create table if not exists public.score_codes (
  event_id   text primary key references public.score_events (event_id) on delete cascade,
  code       text not null unique check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  enabled    boolean not null default true,
  rotated_at timestamptz not null default now()
);
alter table public.score_codes enable row level security;

-- ---------- skips without an account ------------------------------------------
create table if not exists public.score_guests (
  event_id   text not null references public.score_events (event_id) on delete cascade,
  key_hash   text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  team_id    text not null check (team_id ~ '^[1-9][0-9]{0,2}[A-Z]?$'),
  name       text not null check (length(name) between 0 and 40),   -- empty once cleared
  last_seen  timestamptz not null default now(),
  changes    integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (event_id, key_hash)
);
alter table public.score_guests enable row level security;

create table if not exists public.score_guest_log (
  id       bigint generated always as identity primary key,
  at       timestamptz not null default now(),
  event_id text,
  key_hash text not null,
  kind     text not null check (kind in ('fail', 'write'))
);
alter table public.score_guest_log enable row level security;   -- no policy: only the guest functions (run as owner) use it
create index if not exists score_guest_log_at_idx on public.score_guest_log (at);

-- ---------- one row per settled match, with the winner ------------------------
create table if not exists public.score_results (
  event_id    text not null references public.score_events (event_id) on delete cascade,
  game_no     integer not null,
  match_type  text not null default '',
  team_a      text not null,
  team_b      text not null,
  score_a     integer not null,
  score_b     integer not null,
  outcome     text not null check (outcome in ('win', 'tie')),
  winner_team text,
  decided_by  text not null check (decided_by in ('agreed', 'director')),
  decided_at  timestamptz not null default now(),
  check ((outcome = 'tie' and winner_team is null) or (outcome = 'win' and winner_team in (team_a, team_b))),
  primary key (event_id, game_no, match_type, team_a, team_b)
);
alter table public.score_results enable row level security;

-- ---------- small triggers --------------------------------------------------
-- Natural order of team numbers: 1, 1A, 1B, 2, 10
create or replace function public.score_team_le(a text, b text) returns boolean
language sql immutable set search_path = '' as $$
  select (substring(a from '^[0-9]+')::int, coalesce(substring(a from '[A-Z]$'), ''))
      <= (substring(b from '^[0-9]+')::int, coalesce(substring(b from '[A-Z]$'), ''));
$$;

create or replace function public.score_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- A resolution always names the lower team number first (so a pair has one row), and records who and when.
create or replace function public.score_resolution_prepare() returns trigger
language plpgsql set search_path = '' as $$
declare t text; s integer;
begin
  if not public.score_team_le(new.team_a, new.team_b) then
    t := new.team_a; new.team_a := new.team_b; new.team_b := t;
    s := new.score_a; new.score_a := new.score_b; new.score_b := s;
  end if;
  new.resolved_by := (select auth.uid());
  new.resolved_at := now();
  return new;
end $$;

drop trigger if exists score_events_touch on public.score_events;
create trigger score_events_touch before update on public.score_events for each row execute function public.score_touch();
drop trigger if exists score_teams_touch on public.score_teams;
create trigger score_teams_touch before update on public.score_teams for each row execute function public.score_touch();
-- A report's time moves only when the report itself changes (not when an account is deleted and the link is cleared),
-- because a director's choice only holds while no report has changed since.
create or replace function public.score_report_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.game_no, new.match_type, new.team_id, new.opp_id, new.score_for, new.score_against)
     is distinct from (old.game_no, old.match_type, old.team_id, old.opp_id, old.score_for, old.score_against) then
    new.updated_at := now();
  end if;
  return new;
end $$;
drop trigger if exists score_reports_touch on public.score_reports;
create trigger score_reports_touch before update on public.score_reports for each row execute function public.score_report_touch();
drop trigger if exists score_resolutions_prepare on public.score_resolutions;
create trigger score_resolutions_prepare before insert or update on public.score_resolutions for each row execute function public.score_resolution_prepare();

-- ---------- locked matches ------------------------------------------------------
-- A match is locked once it has a stored result (agreed by both skips, or settled by the director). Skips cannot add,
-- change or withdraw a report for a locked match; a director can (the match opens again if a report is removed).
create or replace function public.score_match_locked(p_event text, p_game integer, p_mt text, p_x text, p_y text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.score_results r
                  where r.event_id = p_event and r.game_no = p_game and r.match_type = p_mt
                    and ((r.team_a = p_x and r.team_b = p_y) or (r.team_a = p_y and r.team_b = p_x)));
$$;
revoke all on function public.score_match_locked(text, integer, text, text, text) from public, anon;
grant execute on function public.score_match_locked(text, integer, text, text, text) to authenticated;

-- ---------- row-level security ----------------------------------------------
-- score_events: any signed-in member can read the setup (the skip screen needs it); only directors change it.
drop policy if exists "members read score setup" on public.score_events;
create policy "members read score setup" on public.score_events for select to authenticated using (true);
drop policy if exists "directors set up score entry" on public.score_events;
create policy "directors set up score entry" on public.score_events for insert to authenticated
  with check ((select public.is_link_admin()));
drop policy if exists "directors change score entry setup" on public.score_events;
create policy "directors change score entry setup" on public.score_events for update to authenticated
  using ((select public.is_link_admin())) with check ((select public.is_link_admin()));
drop policy if exists "directors close score entry" on public.score_events;
create policy "directors close score entry" on public.score_events for delete to authenticated
  using ((select public.is_link_admin()));

-- score_teams: a skip reads, adds and changes only their own row, only while the tournament is open.
drop policy if exists "skips read their team number" on public.score_teams;
create policy "skips read their team number" on public.score_teams for select to authenticated
  using (reporter_id = (select auth.uid()) or (select public.is_link_admin()));
drop policy if exists "skips add their team number" on public.score_teams;
create policy "skips add their team number" on public.score_teams for insert to authenticated
  with check (reporter_id = (select auth.uid())
              and exists (select 1 from public.score_events e where e.event_id = score_teams.event_id and e.open));
drop policy if exists "skips change their team number" on public.score_teams;
create policy "skips change their team number" on public.score_teams for update to authenticated
  using (reporter_id = (select auth.uid()))
  with check (reporter_id = (select auth.uid())
              and exists (select 1 from public.score_events e where e.event_id = score_teams.event_id and e.open));
drop policy if exists "directors remove a team number" on public.score_teams;
create policy "directors remove a team number" on public.score_teams for delete to authenticated
  using ((select public.is_link_admin()));

-- score_reports: the checks below are the same for adding and for editing a report.
--   the reporter is the signed-in person; the tournament is open; the team is the one this person gave;
--   the game number is within the director's setup; the kind of match is on the director's list (or empty when there is none).
drop policy if exists "skips read their reports" on public.score_reports;
create policy "skips read their reports" on public.score_reports for select to authenticated
  using (reporter_id = (select auth.uid()) or (select public.is_link_admin()));
drop policy if exists "skips add their reports" on public.score_reports;
create policy "skips add their reports" on public.score_reports for insert to authenticated
  with check (
    reporter_id = (select auth.uid()) and guest_key is null
    and not public.score_match_locked(score_reports.event_id, score_reports.game_no, score_reports.match_type, score_reports.team_id, score_reports.opp_id)
    and exists (select 1 from public.score_teams t
                 where t.event_id = score_reports.event_id and t.reporter_id = (select auth.uid()) and t.team_id = score_reports.team_id)
    and exists (select 1 from public.score_events e
                 where e.event_id = score_reports.event_id and e.open and score_reports.game_no <= e.games
                   and ((cardinality(e.match_types) = 0 and score_reports.match_type = '') or score_reports.match_type = any (e.match_types)))
  );
drop policy if exists "skips edit their reports" on public.score_reports;
create policy "skips edit their reports" on public.score_reports for update to authenticated
  using (reporter_id = (select auth.uid())
         and not public.score_match_locked(score_reports.event_id, score_reports.game_no, score_reports.match_type, score_reports.team_id, score_reports.opp_id))
  with check (
    reporter_id = (select auth.uid()) and guest_key is null
    and not public.score_match_locked(score_reports.event_id, score_reports.game_no, score_reports.match_type, score_reports.team_id, score_reports.opp_id)
    and exists (select 1 from public.score_teams t
                 where t.event_id = score_reports.event_id and t.reporter_id = (select auth.uid()) and t.team_id = score_reports.team_id)
    and exists (select 1 from public.score_events e
                 where e.event_id = score_reports.event_id and e.open and score_reports.game_no <= e.games
                   and ((cardinality(e.match_types) = 0 and score_reports.match_type = '') or score_reports.match_type = any (e.match_types)))
  );
drop policy if exists "skips withdraw their reports" on public.score_reports;
create policy "skips withdraw their reports" on public.score_reports for delete to authenticated
  using (reporter_id = (select auth.uid())
         and not public.score_match_locked(score_reports.event_id, score_reports.game_no, score_reports.match_type, score_reports.team_id, score_reports.opp_id)
         and exists (select 1 from public.score_events e where e.event_id = score_reports.event_id and e.open));
drop policy if exists "directors remove a report" on public.score_reports;
create policy "directors remove a report" on public.score_reports for delete to authenticated
  using ((select public.is_link_admin()));

-- score_resolutions: directors only.
drop policy if exists "directors resolve games" on public.score_resolutions;
create policy "directors resolve games" on public.score_resolutions for all to authenticated
  using ((select public.is_link_admin())) with check ((select public.is_link_admin()));

-- Table rights: no access without signing in; signed-in people are limited further by the policies above.
revoke all on public.score_events, public.score_teams, public.score_reports, public.score_resolutions from anon;
revoke all on public.score_events, public.score_teams, public.score_reports, public.score_resolutions from public;
grant select, insert, update, delete on public.score_events, public.score_teams, public.score_reports, public.score_resolutions to authenticated;

-- ---------- what a skip may see of the other side ---------------------------
-- The other skip's report for a game, but ONLY for a game the caller has already reported themselves (so nobody can
-- read an opponent's score first and copy it). No name or sign-in id is returned, only the numbers and `ref`, an opaque
-- label for the report (the row number). The app uses it to tell two different skips on the same team apart, so a skip
-- sees the same colour the director sees when two people claim one team and disagree. Another skip on the caller's own
-- team who reported the same match is included for the same reason (a team whose skips disagree is red for both).
create or replace function public.score_counterparts(p_event text)
returns table (ref text, game_no integer, match_type text, team_id text, opp_id text, score_for integer, score_against integer, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select 'r' || o.id::text, o.game_no, o.match_type, o.team_id, o.opp_id, o.score_for, o.score_against, o.updated_at
    from public.score_reports o
    join public.score_reports m
      on m.event_id = o.event_id and m.game_no = o.game_no and m.match_type = o.match_type
     and ((m.team_id = o.opp_id and m.opp_id = o.team_id)          -- the other team's report of this match
          or (m.team_id = o.team_id and m.opp_id = o.opp_id))      -- another skip on MY team reporting the same match
   where o.event_id = p_event
     and m.reporter_id = (select auth.uid())
     and o.reporter_id is distinct from (select auth.uid());
$$;

-- The director's choice for the caller's own games only.
create or replace function public.score_my_resolutions(p_event text)
returns table (game_no integer, match_type text, team_a text, team_b text, score_a integer, score_b integer, resolved_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select distinct r.game_no, r.match_type, r.team_a, r.team_b, r.score_a, r.score_b, r.resolved_at
    from public.score_resolutions r
    join public.score_reports m
      on m.event_id = r.event_id and m.game_no = r.game_no and m.match_type = r.match_type
     and m.team_id in (r.team_a, r.team_b) and m.opp_id in (r.team_a, r.team_b)
   where r.event_id = p_event and m.reporter_id = (select auth.uid());
$$;

revoke all on function public.score_counterparts(text) from public, anon;
revoke all on function public.score_my_resolutions(text) from public, anon;
grant execute on function public.score_counterparts(text) to authenticated;
grant execute on function public.score_my_resolutions(text) to authenticated;
revoke all on function public.score_touch() from public, anon;
revoke all on function public.score_resolution_prepare() from public, anon;

-- ---------- row-level security for the new tables ---------------------------
drop policy if exists "directors read codes" on public.score_codes;
create policy "directors read codes" on public.score_codes for select to authenticated using ((select public.is_link_admin()));
-- (codes are written only by score_set_code below)

drop policy if exists "directors read guests" on public.score_guests;
create policy "directors read guests" on public.score_guests for select to authenticated using ((select public.is_link_admin()));
drop policy if exists "directors remove a guest" on public.score_guests;
create policy "directors remove a guest" on public.score_guests for delete to authenticated using ((select public.is_link_admin()));

drop policy if exists "directors read results" on public.score_results;
create policy "directors read results" on public.score_results for select to authenticated using ((select public.is_link_admin()));
-- (results are written only by the triggers below)

revoke all on public.score_codes, public.score_guests, public.score_guest_log, public.score_results from anon, public;
revoke all on public.score_codes, public.score_guests, public.score_guest_log, public.score_results from authenticated;
grant select on public.score_codes, public.score_results to authenticated;
grant select, delete on public.score_guests to authenticated;

-- ---------- the stored winner: one row per settled match ----------------------
-- The same rule as assets/app/score-logic.js (tested against it): a match is settled when each team has reported,
-- each team's skips all gave one score, and the two scores mirror each other; or when the director chose a score
-- AFTER the last report arrived (a director's choice also overrides an agreed score). A settled match gets one row with the winner (or a tie); anything else has no row.
-- The name of a match (same for either team order), used for the lock below and to order locks.
create or replace function public.score_match_key(p_event text, p_game integer, p_mt text, p_x text, p_y text) returns text
language sql immutable set search_path = '' as $$
  select 'score|' || p_event || '|' || p_game || '|' || p_mt || '|' ||
         case when public.score_team_le(p_x, p_y) then p_x || '|' || p_y else p_y || '|' || p_x end;
$$;

create or replace function public.score_refresh_pair(p_event text, p_game integer, p_mt text, p_x text, p_y text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  a text; b text;
  ca integer; cb integer; da integer; db integer; fa integer; aa integer; fb integer; ab integer; ta timestamptz; tb timestamptz;
  r public.score_resolutions;
  sa integer; sb integer; how text; at_ timestamptz; agreed boolean;
begin
  if public.score_team_le(p_x, p_y) then a := p_x; b := p_y; else a := p_y; b := p_x; end if;
  -- One refresh of a match at a time. Without this, two skips whose first reports are saved at the same moment (two open
  -- transactions) could each read only their own uncommitted report and both leave the match unsettled. The lock is held
  -- until the transaction ends, so the later refresh starts after the earlier report is committed and sees it.
  perform pg_advisory_xact_lock(hashtextextended(public.score_match_key(p_event, p_game, p_mt, a, b), 0));
  select count(*), count(distinct (score_for, score_against)), min(score_for), min(score_against), max(updated_at)
    into ca, da, fa, aa, ta
    from public.score_reports where event_id = p_event and game_no = p_game and match_type = p_mt and team_id = a and opp_id = b;
  select count(*), count(distinct (score_for, score_against)), min(score_for), min(score_against), max(updated_at)
    into cb, db, fb, ab, tb
    from public.score_reports where event_id = p_event and game_no = p_game and match_type = p_mt and team_id = b and opp_id = a;
  sa := null;
  if ca > 0 and cb > 0 then
    agreed := (da = 1 and db = 1 and fa = ab and aa = fb);
    select * into r from public.score_resolutions
     where event_id = p_event and game_no = p_game and match_type = p_mt and team_a = a and team_b = b;
    -- the director's choice counts while no report has changed since, and unless it only repeats the agreed score
    if found and r.resolved_at >= greatest(ta, tb) and not (agreed and r.score_a = fa and r.score_b = aa) then
      sa := r.score_a; sb := r.score_b; how := 'director'; at_ := r.resolved_at;
    elsif agreed then
      sa := fa; sb := aa; how := 'agreed'; at_ := greatest(ta, tb);
    end if;
  end if;
  if sa is null then
    delete from public.score_results where event_id = p_event and game_no = p_game and match_type = p_mt and team_a = a and team_b = b;
  else
    insert into public.score_results (event_id, game_no, match_type, team_a, team_b, score_a, score_b, outcome, winner_team, decided_by, decided_at)
    values (p_event, p_game, p_mt, a, b, sa, sb, case when sa = sb then 'tie' else 'win' end,
            case when sa > sb then a when sa < sb then b end, how, at_)
    on conflict (event_id, game_no, match_type, team_a, team_b) do update
      set score_a = excluded.score_a, score_b = excluded.score_b, outcome = excluded.outcome, winner_team = excluded.winner_team,
          decided_by = excluded.decided_by, decided_at = excluded.decided_at;
  end if;
end $$;

create or replace function public.score_reports_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare ko text; kn text;
begin
  if tg_op = 'DELETE' then
    perform public.score_refresh_pair(old.event_id, old.game_no, old.match_type, old.team_id, old.opp_id);
  elsif tg_op = 'INSERT' then
    perform public.score_refresh_pair(new.event_id, new.game_no, new.match_type, new.team_id, new.opp_id);
  else
    -- An edit can move a report from one match to another. Refresh the two in a fixed order (by match key), so two edits
    -- moving reports the opposite way round cannot wait on each other's locks.
    ko := public.score_match_key(old.event_id, old.game_no, old.match_type, old.team_id, old.opp_id);
    kn := public.score_match_key(new.event_id, new.game_no, new.match_type, new.team_id, new.opp_id);
    if ko <= kn then
      perform public.score_refresh_pair(old.event_id, old.game_no, old.match_type, old.team_id, old.opp_id);
      if kn <> ko then perform public.score_refresh_pair(new.event_id, new.game_no, new.match_type, new.team_id, new.opp_id); end if;
    else
      perform public.score_refresh_pair(new.event_id, new.game_no, new.match_type, new.team_id, new.opp_id);
      perform public.score_refresh_pair(old.event_id, old.game_no, old.match_type, old.team_id, old.opp_id);
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    -- using score entry again keeps (or brings back) the member's name for the day; see score_clear_expired_names
    if new.reporter_id is not null then
      update public.score_teams set last_seen = now(), reporter_name = case when reporter_name = '' then 'Member' else reporter_name end
       where event_id = new.event_id and reporter_id = new.reporter_id;
    end if;
  end if;
  return null;
end $$;
create or replace function public.score_resolutions_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then perform public.score_refresh_pair(old.event_id, old.game_no, old.match_type, old.team_a, old.team_b); end if;
  if tg_op in ('INSERT', 'UPDATE') then perform public.score_refresh_pair(new.event_id, new.game_no, new.match_type, new.team_a, new.team_b); end if;
  return null;
end $$;
drop trigger if exists score_reports_result on public.score_reports;
create trigger score_reports_result after insert or update or delete on public.score_reports for each row execute function public.score_reports_changed();
drop trigger if exists score_resolutions_result on public.score_resolutions;
create trigger score_resolutions_result after insert or update or delete on public.score_resolutions for each row execute function public.score_resolutions_changed();
revoke all on function public.score_refresh_pair(text, integer, text, text, text) from public, anon, authenticated;
revoke all on function public.score_reports_changed() from public, anon, authenticated;
revoke all on function public.score_resolutions_changed() from public, anon, authenticated;

-- ---------- names: automatic for members, cleared the morning after ----------------
-- A member's name is taken from their verified membership record (private.members.display_name through
-- private.account_member_links). Nobody types it and a skip cannot set a different one: this trigger overwrites it.
-- Until the name is cleared it is shown to the director on that member's reports. With no verified record it reads "Member".
create or replace function public.score_member_name(p_uid uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select left(m.display_name, 40) from private.account_member_links l join private.members m on m.id = l.member_id
                    where l.auth_subject = p_uid::text and l.claim_status = 'verified' and m.deleted_at is null limit 1), 'Member');
$$;
revoke all on function public.score_member_name(uuid) from public, anon, authenticated;


create or replace function public.score_teams_name() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.reporter_name <> '' then new.reporter_name := public.score_member_name(new.reporter_id); end if;
  return new;
end $$;
drop trigger if exists score_teams_name on public.score_teams;
create trigger score_teams_name before insert or update on public.score_teams for each row execute function public.score_teams_name();

-- A member cannot change their team number while one of their reports belongs to a settled match.
create or replace function public.score_teams_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.team_id is distinct from old.team_id and exists (
       select 1 from public.score_reports r where r.event_id = old.event_id and r.reporter_id = old.reporter_id
          and public.score_match_locked(r.event_id, r.game_no, r.match_type, r.team_id, r.opp_id)) then
    raise exception 'locked';
  end if;
  return new;
end $$;
drop trigger if exists score_teams_guard on public.score_teams;
create trigger score_teams_guard before update on public.score_teams for each row execute function public.score_teams_guard();

-- Blanks every display name (members' and visitors') not used since the most recent 6 am California time.
-- Scores, team numbers, results, winners and the visitor's phone-key hash stay (the director's "Remove guest names" button
-- clears the keys too). Safe to run any time, as often as you like.
create or replace function public.score_clear_expired_names() returns void
language plpgsql security definer set search_path = '' as $$
declare local_now timestamp := now() at time zone 'America/Los_Angeles'; b timestamp; cutoff timestamptz;
begin
  b := date_trunc('day', local_now) + interval '6 hours';
  if local_now < b then b := b - interval '1 day'; end if;
  cutoff := b at time zone 'America/Los_Angeles';
  update public.score_teams set reporter_name = '' where reporter_name <> '' and last_seen < cutoff;
  update public.score_guests set name = '' where name <> '' and last_seen < cutoff;
end $$;
create or replace function public.score_clear_names_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.score_clear_expired_names();
  return null;
end $$;
drop trigger if exists score_reports_clear_names on public.score_reports;
create trigger score_reports_clear_names after insert on public.score_reports for each statement execute function public.score_clear_names_trigger();
revoke all on function public.score_clear_expired_names() from public, anon;
grant execute on function public.score_clear_expired_names() to authenticated;   -- the board calls it when a director opens it
revoke all on function public.score_clear_names_trigger() from public, anon, authenticated;

-- ---------- the no-account path ----------------------------------------------
-- Every guest call goes through score_guest_gate: it checks the key and the tournament code, applies the rate limits,
-- and says which tournament it is. The device key is a long random string made on the phone; only its SHA-256 hash is
-- stored. The calls ANSWER with {"error": "..."} instead of raising, because a raised error would undo the log entry that
-- the rate limit counts. Errors are short words the app turns into plain sentences:
--   bad_code, too_many_tries, closed, slow_down, team_taken, join_first, bad_input, locked (the match is settled).
--   wrong codes:  8 in 10 minutes from one device, or 30 in 10 minutes from all devices together, stops guesses for the
--                 rest of that window (so the code cannot be guessed; the cost is that a flood of wrong guesses can pause
--                 the no-account path for a few minutes, which signed-in members do not feel).
--   writes:       20 in 10 minutes per device, 600 in 10 minutes per tournament (attempts count, valid or not).
create or replace function public.score_guest_gate(p_code text, p_key text, p_write boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare h text; ev public.score_events; c text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
begin
  if p_key is null or p_key !~ '^[A-Za-z0-9]{32,128}$' then return jsonb_build_object('error', 'bad_input'); end if;
  h := encode(sha256(convert_to(p_key, 'UTF8')), 'hex');
  delete from public.score_guest_log where at < now() - interval '1 day';
  if (select count(*) from public.score_guest_log where kind = 'fail' and key_hash = h and at > now() - interval '10 minutes') >= 8
     or (select count(*) from public.score_guest_log where kind = 'fail' and at > now() - interval '10 minutes') >= 30 then
    return jsonb_build_object('error', 'too_many_tries');
  end if;
  select e.* into ev from public.score_codes k join public.score_events e on e.event_id = k.event_id where k.code = c and k.enabled;
  if not found then
    insert into public.score_guest_log (key_hash, kind) values (h, 'fail');
    return jsonb_build_object('error', 'bad_code');
  end if;
  if p_write then
    if not ev.open then return jsonb_build_object('error', 'closed'); end if;
    if (select count(*) from public.score_guest_log where kind = 'write' and key_hash = h and at > now() - interval '10 minutes') >= 20
       or (select count(*) from public.score_guest_log where kind = 'write' and event_id = ev.event_id and at > now() - interval '10 minutes') >= 600 then
      return jsonb_build_object('error', 'slow_down');
    end if;
    insert into public.score_guest_log (event_id, key_hash, kind) values (ev.event_id, h, 'write');
  end if;
  return jsonb_build_object('event_id', ev.event_id);
end $$;

-- What a no-account skip sees: the tournament setup, their own team and reports, the other skip's numbers for games they
-- have reported, and the director's choice for those games. Same rules as the signed-in path.
create or replace function public.score_guest_state(p_code text, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare gate jsonb; ev public.score_events; h text := encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex'); g public.score_guests;
begin
  gate := public.score_guest_gate(p_code, p_key, false);
  if gate ? 'error' then return gate; end if;
  select * into ev from public.score_events where event_id = gate ->> 'event_id';
  select * into g from public.score_guests where event_id = ev.event_id and key_hash = h;
  return jsonb_build_object(
    'event_id', ev.event_id, 'open', ev.open, 'games', ev.games, 'teams', ev.teams, 'match_types', to_jsonb(ev.match_types),
    'team', coalesce(g.team_id, ''), 'name', coalesce(g.name, ''),
    'reports', coalesce((select jsonb_agg(jsonb_build_object('game_no', r.game_no, 'match_type', r.match_type, 'team_id', r.team_id, 'opp_id', r.opp_id,
                  'score_for', r.score_for, 'score_against', r.score_against, 'updated_at', r.updated_at) order by r.game_no, r.match_type)
                  from public.score_reports r where r.event_id = ev.event_id and r.guest_key = h), '[]'::jsonb),
    'others', coalesce((select jsonb_agg(jsonb_build_object('ref', 'r' || o.id::text, 'game_no', o.game_no, 'match_type', o.match_type, 'team_id', o.team_id, 'opp_id', o.opp_id,
                  'score_for', o.score_for, 'score_against', o.score_against, 'updated_at', o.updated_at))
                  from public.score_reports o join public.score_reports m
                    on m.event_id = o.event_id and m.game_no = o.game_no and m.match_type = o.match_type
                   and ((m.team_id = o.opp_id and m.opp_id = o.team_id) or (m.team_id = o.team_id and m.opp_id = o.opp_id))
                  where o.event_id = ev.event_id and m.guest_key = h and o.guest_key is distinct from h), '[]'::jsonb),
    'resolutions', coalesce((select jsonb_agg(distinct jsonb_build_object('game_no', x.game_no, 'match_type', x.match_type, 'team_a', x.team_a, 'team_b', x.team_b,
                  'score_a', x.score_a, 'score_b', x.score_b, 'resolved_at', x.resolved_at))
                  from public.score_resolutions x join public.score_reports m
                    on m.event_id = x.event_id and m.game_no = x.game_no and m.match_type = x.match_type
                   and m.team_id in (x.team_a, x.team_b) and m.opp_id in (x.team_a, x.team_b)
                  where x.event_id = ev.event_id and m.guest_key = h), '[]'::jsonb));
end $$;

-- Give a team number and a name (or initials). A number someone else already gave is refused (ask the director).
create or replace function public.score_guest_join(p_code text, p_key text, p_team text, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare gate jsonb; ev public.score_events; h text := encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex'); g public.score_guests; nm text := btrim(coalesce(p_name, ''));
begin
  gate := public.score_guest_gate(p_code, p_key, true);
  if gate ? 'error' then return gate; end if;
  select * into ev from public.score_events where event_id = gate ->> 'event_id';
  if p_team is null or p_team !~ '^[1-9][0-9]{0,2}[A-Z]?$' or length(nm) < 1 or length(nm) > 40 then return jsonb_build_object('error', 'bad_input'); end if;
  if exists (select 1 from public.score_guests x where x.event_id = ev.event_id and x.team_id = p_team and x.key_hash <> h)
     or exists (select 1 from public.score_teams t where t.event_id = ev.event_id and t.team_id = p_team) then
    return jsonb_build_object('error', 'team_taken');
  end if;
  select * into g from public.score_guests where event_id = ev.event_id and key_hash = h;
  if found and g.team_id <> p_team and exists (select 1 from public.score_reports r where r.event_id = ev.event_id and r.guest_key = h
        and public.score_match_locked(r.event_id, r.game_no, r.match_type, r.team_id, r.opp_id)) then
    return jsonb_build_object('error', 'locked');   -- a settled match already carries this team number
  end if;
  if found and g.team_id <> p_team and g.changes >= 3 then return jsonb_build_object('error', 'slow_down'); end if;
  insert into public.score_guests (event_id, key_hash, team_id, name) values (ev.event_id, h, p_team, nm)
  on conflict (event_id, key_hash) do update
    set team_id = excluded.team_id, name = excluded.name, updated_at = now(), last_seen = now(),
        changes = public.score_guests.changes + case when public.score_guests.team_id <> excluded.team_id then 1 else 0 end;
  return jsonb_build_object('ok', true);
end $$;

-- Send (or correct) one report as the team this device gave.
create or replace function public.score_guest_report(p_code text, p_key text, p_game integer, p_match_type text, p_opp text, p_for integer, p_against integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare gate jsonb; ev public.score_events; h text := encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex'); g public.score_guests; mt text := coalesce(p_match_type, '');
begin
  gate := public.score_guest_gate(p_code, p_key, true);
  if gate ? 'error' then return gate; end if;
  select * into ev from public.score_events where event_id = gate ->> 'event_id';
  select * into g from public.score_guests where event_id = ev.event_id and key_hash = h;
  if not found then return jsonb_build_object('error', 'join_first'); end if;
  if p_game is null or p_game < 1 or p_game > ev.games
     or p_opp is null or p_opp !~ '^[1-9][0-9]{0,2}[A-Z]?$' or p_opp = g.team_id
     or p_for is null or p_for not between 0 and 99 or p_against is null or p_against not between 0 and 99
     or not ((cardinality(ev.match_types) = 0 and mt = '') or mt = any (ev.match_types)) then
    return jsonb_build_object('error', 'bad_input');
  end if;
  -- Locked if the match being sent is settled, OR the report this would replace belongs to a settled match
  -- (otherwise a changed opponent or team number would pull a report out from under a confirmed result).
  if public.score_match_locked(ev.event_id, p_game, mt, g.team_id, p_opp)
     or exists (select 1 from public.score_reports old
                 where old.event_id = ev.event_id and old.game_no = p_game and old.match_type = mt and old.guest_key = h
                   and public.score_match_locked(old.event_id, old.game_no, old.match_type, old.team_id, old.opp_id)) then
    return jsonb_build_object('error', 'locked');
  end if;
  update public.score_guests set last_seen = now() where event_id = ev.event_id and key_hash = h;
  insert into public.score_reports (event_id, reporter_id, guest_key, game_no, match_type, team_id, opp_id, score_for, score_against)
  values (ev.event_id, null, h, p_game, mt, g.team_id, p_opp, p_for, p_against)
  on conflict (event_id, game_no, match_type, guest_key) where guest_key is not null do update
    set team_id = excluded.team_id, opp_id = excluded.opp_id, score_for = excluded.score_for, score_against = excluded.score_against;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.score_guest_gate(text, text, boolean) from public, anon, authenticated;
revoke all on function public.score_guest_state(text, text) from public;
revoke all on function public.score_guest_join(text, text, text, text) from public;
revoke all on function public.score_guest_report(text, text, integer, text, text, integer, integer) from public;
grant execute on function public.score_guest_state(text, text) to anon, authenticated;
grant execute on function public.score_guest_join(text, text, text, text) to anon, authenticated;
grant execute on function public.score_guest_report(text, text, integer, text, text, integer, integer) to anon, authenticated;

-- ---------- director only: the code, and clearing guest names ------------------
-- Makes the tournament code (6 letters and digits, no 0/O/1/I) the first time, a new one when p_rotate is true (the old
-- code stops working at once), and switches it on or off. Returns the code. Needs a row in score_events first.
create or replace function public.score_set_code(p_event text, p_enabled boolean, p_rotate boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare k public.score_codes; c text; alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; hex text; i integer;
begin
  if not (select public.is_link_admin()) then raise exception 'directors only'; end if;
  if not exists (select 1 from public.score_events where event_id = p_event) then raise exception 'set up the tournament first'; end if;
  select * into k from public.score_codes where event_id = p_event;
  if not found or p_rotate then
    loop
      c := ''; hex := replace(gen_random_uuid()::text, '-', '');
      for i in 0..5 loop c := c || substr(alphabet, (('x' || substr(hex, i * 2 + 1, 2))::bit(8)::integer % 32) + 1, 1); end loop;
      exit when not exists (select 1 from public.score_codes where code = c);
    end loop;
    insert into public.score_codes (event_id, code, enabled, rotated_at) values (p_event, c, coalesce(p_enabled, true), now())
    on conflict (event_id) do update set code = excluded.code, enabled = excluded.enabled, rotated_at = now();
    return c;
  end if;
  update public.score_codes set enabled = coalesce(p_enabled, enabled) where event_id = p_event;
  return k.code;
end $$;

-- After the tournament: forget who the no-account skips were. The scores and team numbers stay as the record.
create or replace function public.score_forget_guests(p_event text) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not (select public.is_link_admin()) then raise exception 'directors only'; end if;
  update public.score_reports set guest_key = null where event_id = p_event and guest_key is not null;
  delete from public.score_guests where event_id = p_event;
  get diagnostics n = row_count;
  delete from public.score_guest_log where event_id = p_event;
  return n;
end $$;
revoke all on function public.score_set_code(text, boolean, boolean) from public, anon;
revoke all on function public.score_forget_guests(text) from public, anon;
grant execute on function public.score_set_code(text, boolean, boolean) to authenticated;
grant execute on function public.score_forget_guests(text) to authenticated;

-- Optional belt and braces: if pg_cron is switched on in Supabase (Database > Extensions), this clears names at 6:05 am
-- California time even when nobody writes a report or opens the board. Not needed for the feature; not run by this file.
--   select cron.schedule('score-clear-names', '5 13,14 * * *', $$select public.score_clear_expired_names()$$);   -- 13:05 and 14:05 UTC cover both daylight and standard time

-- ---------- CHECK after running (read-only) ---------------------------------
-- All four tables must show row level security on, and the advisors must show no new warning:
--   select relname, relrowsecurity from pg_class
--    where relnamespace = 'public'::regnamespace and relname like 'score\_%' and relkind = 'r';
-- Before the first tournament: as a director, insert one score_events row with open = false, then switch it on
-- from the app (Director tools > score board > Setup). Test with two made-up skips on a practice event.

-- ---------- UNDO (only if the feature is dropped; this deletes every score entered) ----------
-- drop function if exists public.score_counterparts(text), public.score_my_resolutions(text),
--   public.score_guest_state(text, text), public.score_guest_join(text, text, text, text),
--   public.score_guest_report(text, text, integer, text, text, integer, integer), public.score_guest_gate(text, text, boolean),
--   public.score_set_code(text, boolean, boolean), public.score_forget_guests(text), public.score_refresh_pair(text, integer, text, text, text),
--   public.score_match_locked(text, integer, text, text, text), public.score_match_key(text, integer, text, text, text), public.score_teams_guard(), public.score_member_name(uuid), public.score_clear_expired_names(), public.score_clear_names_trigger(), public.score_teams_name();
-- drop table if exists public.score_results, public.score_guest_log, public.score_guests, public.score_codes,
--   public.score_resolutions, public.score_reports, public.score_teams, public.score_events;
-- drop function if exists public.score_team_le(text, text), public.score_touch(), public.score_report_touch(),
--   public.score_resolution_prepare(), public.score_reports_changed(), public.score_resolutions_changed();
