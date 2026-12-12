-- ============================================================================
-- 0021 (Supabase) -- in-app tournament entries: team, players, how they pay, and whether it was paid.
-- STATUS: written 2026-12-11, NOT APPLIED. Nothing in the app calls these tables unless the ENTRY_ON flag in
-- assets/app/app.js is switched to true AND the entry function is switched on (see docs/in-app-entry.md), so applying
-- this file changes nothing for members by itself.
-- Run by hand in the SQL Editor (Giulia), as one file, after 0007 (it needs public.is_link_admin()).
--
-- What it adds (schema public, row-level security ON in this same file):
--   app_entries            one row per team entry: tournament, team name, the players (positions and names, kept as
--                          one list), which green (A or B) if the tournament has two, who is paying, how (PayPal,
--                          check or cash), the amount, and the status: pending, paid, received, refunded.
--   app_entry_payments     one row per PayPal payment, written ONLY by the server (service role). Never by the app.
--                          Holds PayPal's order and capture ids, amount and status. Never any card details.
--   app_entry_webhooks     PayPal notification ids already handled (so a repeat is ignored). Server only.
--   app_entry_mark_received / app_entry_undo_received / app_entry_mark_refunded / app_entry_set_team_no
--                          director-only functions (public.is_link_admin(), the same check as "Run this event").
--
-- Who can do what:
--   a signed-in person   reads only THEIR OWN entries. Can change only team name, green, who pays and phone, and only
--                        while the entry is still pending. Cannot create an entry directly (the server function does,
--                        because it sets the price from the tournament's own data), cannot change status, amount,
--                        order ids or players, cannot delete.
--   a director           reads every entry and payment row, and marks check/cash received, marks refunded, undoes a
--                        wrong "received", sets the team number. All through the functions below, never by editing rows.
--   nobody signed out    nothing at all.
--   the server           (service role) creates entries and records payments. It bypasses row-level security by design,
--                        which is why it is the only thing that can say "paid".
--
-- Refunds: nobody is refunded before the tournament. The director (Anne) refunds players herself in PayPal after the
-- tournament. Nothing here moves money. app_entry_mark_refunded only records that it has been done.
--
-- Account deletion: owner_id is cleared (the entry stays as the tournament's record for the director). contact_email
-- and contact_phone stay with it until the day after the tournament, when app_entry_clear_contacts() blanks them.
-- See docs/in-app-entry.md, "Privacy wording".
--
-- TO UNDO: the drop statements at the bottom of this file (commented out). Nothing else depends on these objects.
-- ============================================================================

-- ---------- entries ----------------------------------------------------------
create table if not exists public.app_entries (
  id            uuid primary key default gen_random_uuid(),
  ref           text not null unique check (ref ~ '^[A-Z0-9]{6,10}$'),            -- short code to write on a check
  event_id      text not null check (event_id ~ '^[a-z0-9-]{3,100}$'),            -- events-data.json id
  owner_id      uuid references auth.users (id) on delete set null,
  team_name     text not null check (length(btrim(team_name)) between 2 and 60),
  players       jsonb not null check (jsonb_typeof(players) = 'array' and jsonb_array_length(players) between 1 and 8),
                                                                                  -- [{"role":"Skip","name":"..."}, ...] in playing order
  green         text check (green in ('A', 'B')),                                 -- only for tournaments with two greens
  payer_index   integer check (payer_index between 0 and 7),                      -- which player pays; null = someone else
  payer_name    text not null default '' check (length(payer_name) <= 100),
  contact_email text not null default '' check (length(contact_email) <= 200),
  contact_phone text not null default '' check (length(contact_phone) <= 40),
  method        text not null check (method in ('paypal', 'check', 'cash')),
  status        text not null default 'pending' check (status in ('pending', 'paid', 'received', 'refunded')),
  amount_cents  integer not null check (amount_cents >= 0),
  currency      text not null default 'USD' check (currency = 'USD'),
  paypal_order_id    text unique,
  paypal_approve_url text check (paypal_approve_url is null or paypal_approve_url ~ '^https://([a-z0-9-]+\.)*paypal\.com/'),
  paid_at       timestamptz,
  received_at   timestamptz,
  received_by   uuid references auth.users (id) on delete set null,
  refunded_at   timestamptz,
  refunded_by   uuid references auth.users (id) on delete set null,
  team_no       text check (team_no is null or team_no ~ '^[1-9][0-9]{0,2}[A-Z]?$'),   -- from the draw, later
  needs_review  text check (needs_review is null or length(needs_review) <= 200),      -- the server flags odd payments here
  event_end_date date,                                                             -- last day of the tournament (set by the server); decides when contact details are cleared
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table public.app_entries enable row level security;
-- one live entry per person per tournament (a refunded one does not block entering again)
create unique index if not exists app_entries_one_per_owner
  on public.app_entries (event_id, owner_id) where owner_id is not null and status <> 'refunded';
create index if not exists app_entries_event_idx on public.app_entries (event_id, status);
create index if not exists app_entries_owner_idx on public.app_entries (owner_id);

create or replace function public.app_entries_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists app_entries_touch on public.app_entries;
create trigger app_entries_touch before update on public.app_entries for each row execute function public.app_entries_touch();

-- Table rights: Supabase gives every table to the app roles by default, so take it all back first.
revoke all on public.app_entries from anon, authenticated;
grant select on public.app_entries to authenticated;
grant update (team_name, green, payer_index, payer_name, contact_phone) on public.app_entries to authenticated;

drop policy if exists "read own entries" on public.app_entries;
create policy "read own entries" on public.app_entries for select to authenticated using (owner_id = auth.uid());
drop policy if exists "directors read entries" on public.app_entries;
create policy "directors read entries" on public.app_entries for select to authenticated using (public.is_link_admin());
drop policy if exists "fix own pending entry" on public.app_entries;
create policy "fix own pending entry" on public.app_entries for update to authenticated
  using (owner_id = auth.uid() and status = 'pending')
  with check (owner_id = auth.uid() and status = 'pending');
-- no insert policy and no delete policy: the server creates entries, nobody deletes them

-- ---------- PayPal payments (server only) -----------------------------------
create table if not exists public.app_entry_payments (
  id                bigint generated always as identity primary key,
  entry_id          uuid references public.app_entries (id) on delete set null,   -- null = a payment we could not match
  paypal_order_id   text,
  paypal_capture_id text unique,
  custom_id         text,
  status            text not null check (status in ('captured', 'flagged', 'orphan', 'resolved')),   -- resolved = a director refunded it in PayPal and cleared it
  amount_cents      integer check (amount_cents is null or amount_cents >= 0),
  currency          text check (currency is null or length(currency) = 3),
  source            text not null default 'capture' check (source in ('capture', 'webhook', 'reconcile')),
  created_at        timestamptz not null default now()
);
alter table public.app_entry_payments enable row level security;
create index if not exists app_entry_payments_entry_idx on public.app_entry_payments (entry_id);
revoke all on public.app_entry_payments from anon, authenticated;
grant select on public.app_entry_payments to authenticated;
drop policy if exists "read own payments" on public.app_entry_payments;
create policy "read own payments" on public.app_entry_payments for select to authenticated
  using (exists (select 1 from public.app_entries e where e.id = entry_id and e.owner_id = auth.uid()));
drop policy if exists "directors read payments" on public.app_entry_payments;
create policy "directors read payments" on public.app_entry_payments for select to authenticated using (public.is_link_admin());
-- no insert, update or delete policy and no such grant: only the server (service role) writes payments

-- ---------- PayPal notifications already handled (server only) --------------
create table if not exists public.app_entry_webhooks (
  event_id    text primary key,
  received_at timestamptz not null default now()
);
alter table public.app_entry_webhooks enable row level security;   -- no policy, no grant: server only
revoke all on public.app_entry_webhooks from anon, authenticated;

-- ---------- director functions ----------------------------------------------
-- All of them: signed-in directors only (public.is_link_admin()), and each says plainly why it refused.
create or replace function public.app_entry_mark_received(p_id uuid) returns public.app_entries
language plpgsql security definer set search_path = '' as $$
declare r public.app_entries;
begin
  if not public.is_link_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  select * into r from public.app_entries where id = p_id for update;
  if not found then raise exception 'not_found'; end if;
  if r.status = 'received' then return r; end if;                       -- a second tap changes nothing
  if r.status <> 'pending' then raise exception 'not_pending'; end if;
  if r.method = 'paypal' then raise exception 'paypal_entry'; end if;    -- PayPal payments are recorded by the server only
  update public.app_entries set status = 'received', received_at = now(), received_by = auth.uid() where id = p_id returning * into r;
  return r;
end $$;

create or replace function public.app_entry_undo_received(p_id uuid) returns public.app_entries
language plpgsql security definer set search_path = '' as $$
declare r public.app_entries;
begin
  if not public.is_link_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  select * into r from public.app_entries where id = p_id for update;
  if not found then raise exception 'not_found'; end if;
  if r.status = 'pending' then return r; end if;
  if r.status <> 'received' then raise exception 'not_received'; end if;
  update public.app_entries set status = 'pending', received_at = null, received_by = null where id = p_id returning * into r;
  return r;
end $$;

-- Only records a refund that was already made by hand in PayPal (or by check). Never moves money.
create or replace function public.app_entry_mark_refunded(p_id uuid) returns public.app_entries
language plpgsql security definer set search_path = '' as $$
declare r public.app_entries;
begin
  if not public.is_link_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  select * into r from public.app_entries where id = p_id for update;
  if not found then raise exception 'not_found'; end if;
  if r.status = 'refunded' then return r; end if;
  if r.status not in ('paid', 'received') then raise exception 'nothing_to_refund'; end if;
  update public.app_entries set status = 'refunded', refunded_at = now(), refunded_by = auth.uid(), needs_review = null where id = p_id returning * into r;
  return r;
end $$;

create or replace function public.app_entry_set_team_no(p_id uuid, p_team_no text) returns public.app_entries
language plpgsql security definer set search_path = '' as $$
declare r public.app_entries; t text := nullif(upper(btrim(coalesce(p_team_no, ''))), '');
begin
  if not public.is_link_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  if t is not null and t !~ '^[1-9][0-9]{0,2}[A-Z]?$' then raise exception 'bad_team_no'; end if;
  update public.app_entries set team_no = t where id = p_id returning * into r;
  if not found then raise exception 'not_found'; end if;
  return r;
end $$;

-- A PayPal payment arrived that did not match the entry (for example the price changed while it was going through). The
-- entry stays pending with a note, and the player cannot start another checkout. The director then chooses:
--   'paid'    the payment is fine: the entry becomes paid, at the amount PayPal actually took (needs a payment on record)
--   'cleared' she refunded it in PayPal herself: the note and the old PayPal order are cleared so the player can pay again
-- Never moves money.
create or replace function public.app_entry_resolve_review(p_id uuid, p_what text) returns public.app_entries
language plpgsql security definer set search_path = '' as $$
declare r public.app_entries; pay public.app_entry_payments;
begin
  if not public.is_link_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  if p_what not in ('paid', 'cleared') then raise exception 'bad_choice'; end if;
  select * into r from public.app_entries where id = p_id for update;
  if not found then raise exception 'not_found'; end if;
  if r.status <> 'pending' or r.needs_review is null then raise exception 'nothing_to_resolve'; end if;
  if p_what = 'paid' then
    select * into pay from public.app_entry_payments where entry_id = p_id and status in ('flagged', 'captured') order by id desc limit 1;
    if not found then raise exception 'no_payment_on_record'; end if;
    update public.app_entries set status = 'paid', method = 'paypal', paid_at = now(), amount_cents = coalesce(pay.amount_cents, amount_cents), needs_review = null,
      paypal_order_id = coalesce(pay.paypal_order_id, paypal_order_id), paypal_approve_url = case when pay.paypal_order_id is null then paypal_approve_url else null end   -- the order that was actually paid, not a newer unpaid one
      where id = p_id returning * into r;
    update public.app_entry_payments set status = 'captured' where id = pay.id;
  else
    update public.app_entries set needs_review = null, paypal_order_id = null, paypal_approve_url = null where id = p_id returning * into r;
    -- remember the choice: if PayPal repeats the same capture later, it is not treated as a new problem
    update public.app_entry_payments set status = 'resolved' where entry_id = p_id and status = 'flagged';
  end if;
  return r;
end $$;

revoke all on function public.app_entry_mark_received(uuid), public.app_entry_undo_received(uuid),
  public.app_entry_mark_refunded(uuid), public.app_entry_set_team_no(uuid, text), public.app_entry_resolve_review(uuid, text) from public, anon;
grant execute on function public.app_entry_mark_received(uuid), public.app_entry_undo_received(uuid),
  public.app_entry_mark_refunded(uuid), public.app_entry_set_team_no(uuid, text), public.app_entry_resolve_review(uuid, text) to authenticated;

-- ---------- contact details are kept until the day after the tournament ---------
-- Decision (Giulia, Dec 12): the entrant's email and phone are kept until the day after the tournament, then cleared.
-- app_entry_clear_contacts() blanks contact_email and contact_phone on every entry whose tournament ended before
-- today, counting the day as ending at 6 am California time (the same rule as score-entry names). The team, players,
-- amount and dates stay as the tournament's record. Safe to run any time, as often as you like. It runs when anyone
-- enters (trigger below) and when a director opens the list; if pg_cron is switched on it can also run every morning:
--   select cron.schedule('entries-clear-contacts', '5 13,14 * * *', $$select public.app_entry_clear_contacts()$$);
create or replace function public.app_entry_clear_contacts() returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.app_entries set contact_email = '', contact_phone = ''
   where event_end_date is not null
     and ((now() at time zone 'America/Los_Angeles') - interval '6 hours')::date > event_end_date
     and (contact_email <> '' or contact_phone <> '');
  get diagnostics n = row_count;
  return n;
end $$;
create or replace function public.app_entry_clear_contacts_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin perform public.app_entry_clear_contacts(); return null; end $$;
drop trigger if exists app_entries_clear_contacts on public.app_entries;
create trigger app_entries_clear_contacts after insert on public.app_entries
  for each statement execute function public.app_entry_clear_contacts_trigger();
revoke all on function public.app_entry_clear_contacts(), public.app_entry_clear_contacts_trigger() from public, anon;
grant execute on function public.app_entry_clear_contacts() to authenticated;

-- ---------- TO UNDO (copy out and run only if you really want to remove it all) ----------
-- drop function if exists public.app_entry_mark_received(uuid), public.app_entry_undo_received(uuid),
--   public.app_entry_mark_refunded(uuid), public.app_entry_set_team_no(uuid, text), public.app_entry_resolve_review(uuid, text);
-- drop table if exists public.app_entry_webhooks, public.app_entry_payments, public.app_entries;
-- drop function if exists public.app_entries_touch(), public.app_entry_clear_contacts(), public.app_entry_clear_contacts_trigger();
