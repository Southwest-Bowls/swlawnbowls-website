-- ============================================================================
-- 0016 (Supabase) -- remembers which one-time alerts have already gone out ("Entries are open").
-- STATUS: written 2026-12-11, NOT YET APPLIED. Run by hand in the SQL Editor (Giulia), after 0015_player_alerts.sql.
--
-- The sender (api/push/_lib/notify.js) calls claim_alert('entries-open:<event id>') just before it sends an
-- "Entries are open" alert. The first call for a tournament answers true; every later call answers false, so the
-- same tournament never alerts twice, even if entries are closed and opened again or the workflow runs again.
-- release_alert() gives a record back when nothing at all was delivered, so a re-run can try again.
-- Until this file is applied the sender cannot confirm a tournament is new, so it sends NO "Entries are open" alerts
-- (it skips them with "could not check"). Other alerts are not affected.
-- Both functions are for the server-side sender only (service role); no app user can call them.
-- ============================================================================
CREATE TABLE IF NOT EXISTS private.alerts_sent (
  key     text PRIMARY KEY,
  sent_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.alerts_sent ENABLE ROW LEVEL SECURITY;   -- no policies: only the functions below touch it

CREATE OR REPLACE FUNCTION public.claim_alert(p_key text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF length(coalesce(p_key, '')) < 3 OR length(p_key) > 200 THEN RAISE EXCEPTION 'bad key'; END IF;
  INSERT INTO private.alerts_sent (key) VALUES (p_key) ON CONFLICT (key) DO NOTHING;
  RETURN FOUND;   -- true only for the call that inserted the row
END $$;

CREATE OR REPLACE FUNCTION public.release_alert(p_key text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  DELETE FROM private.alerts_sent WHERE key = p_key;
$$;

REVOKE ALL ON FUNCTION public.claim_alert(text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_alert(text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_alert(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_alert(text) TO service_role;
