-- ============================================================================
-- 0016 (Supabase) -- "Send me a test alert" (App settings > Tournament alerts).
-- STATUS: written 2026-12-11, NOT YET APPLIED. Run by hand in the SQL Editor (Giulia), after 0013_devices.sql.
--
-- What it adds:
--   private.devices.last_test_alert_at: when this phone last asked for a test alert (the one-per-minute limit).
--   claim_test_alert(subject, token): given the signed-in member's id and ONE phone token, it checks that the phone
--   belongs to that member, enforces the one-minute limit, records the time, and hands back that one token.
--   It can never return another member's token, and never more than one row.
-- Only the server-side sender (service role) can call it; no app user can. Run the whole file in one go.
-- ============================================================================
ALTER TABLE private.devices ADD COLUMN IF NOT EXISTS last_test_alert_at timestamptz;

CREATE OR REPLACE FUNCTION public.claim_test_alert(p_subject text, p_token text)
RETURNS TABLE (out_status text, out_token text, out_platform text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE d private.devices%ROWTYPE;
BEGIN
  IF coalesce(p_subject, '') = '' OR coalesce(p_token, '') = '' THEN
    RETURN QUERY SELECT 'no_device'::text, NULL::text, NULL::text; RETURN;
  END IF;
  -- One statement checks ownership and the limit and records the time, so two quick taps cannot both pass.
  UPDATE private.devices SET last_test_alert_at = now()
   WHERE token = p_token AND auth_subject = p_subject
     AND (last_test_alert_at IS NULL OR last_test_alert_at < now() - interval '1 minute')
  RETURNING * INTO d;
  IF FOUND THEN
    RETURN QUERY SELECT 'ok'::text, d.token, d.platform; RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM private.devices WHERE token = p_token AND auth_subject = p_subject) THEN
    RETURN QUERY SELECT 'rate_limited'::text, NULL::text, NULL::text;
  ELSE
    RETURN QUERY SELECT 'no_device'::text, NULL::text, NULL::text;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.claim_test_alert(text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_test_alert(text, text) TO service_role;
