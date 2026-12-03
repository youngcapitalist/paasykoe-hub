-- Canonical email key + atomic unsubscribe RPC used by nurture-unsubscribe
-- and handle-email-unsubscribe edge functions.

CREATE OR REPLACE FUNCTION public.canonical_email_key(addr text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  WITH n AS (
    SELECT lower(trim(addr)) AS e
  ),
  parts AS (
    SELECT
      e,
      split_part(e, '@', 1) AS local_raw,
      CASE
        WHEN split_part(e, '@', 2) = 'googlemail.com' THEN 'gmail.com'
        ELSE split_part(e, '@', 2)
      END AS domain
    FROM n
  ),
  cleaned AS (
    SELECT
      CASE
        WHEN domain IN ('gmail.com','googlemail.com','outlook.com','hotmail.com','live.com','icloud.com','me.com','mac.com')
          THEN split_part(local_raw, '+', 1)
        ELSE local_raw
      END AS local_no_plus,
      domain
    FROM parts
  )
  SELECT
    CASE
      WHEN domain IN ('gmail.com','googlemail.com')
        THEN replace(local_no_plus, '.', '') || '@' || domain
      ELSE local_no_plus || '@' || domain
    END
  FROM cleaned;
$$;

CREATE OR REPLACE FUNCTION public.unsubscribe_by_email(p_email text, p_token_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(trim(p_email));
  v_key text := public.canonical_email_key(p_email);
  v_now timestamptz := now();
  v_nurture int := 0;
  v_drip int := 0;
  v_tokens int := 0;
  v_meta jsonb;
BEGIN
  IF v_email IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'missing_email';
  END IF;

  v_meta := jsonb_build_object('via','unsubscribe_by_email','at',v_now,'email_key',v_key);

  -- Deduped: when v_email = v_key a multi-row INSERT ... ON CONFLICT fails.
  INSERT INTO suppressed_emails (email, reason, metadata)
  SELECT DISTINCT ON (addr) addr, 'unsubscribe', v_meta
  FROM unnest(ARRAY[v_email, v_key]) AS addr
  WHERE addr IS NOT NULL AND addr <> ''
  ORDER BY addr
  ON CONFLICT (email) DO UPDATE
    SET reason = EXCLUDED.reason,
        metadata = coalesce(suppressed_emails.metadata, '{}'::jsonb) || EXCLUDED.metadata;

  UPDATE lead_drip_enrollments
  SET status = 'cancelled', updated_at = v_now
  WHERE status IS DISTINCT FROM 'cancelled'
    AND (
      lower(email) = v_email
      OR email_key = v_key
      OR public.canonical_email_key(email) = v_key
    );
  GET DIAGNOSTICS v_drip = ROW_COUNT;

  UPDATE active_nurture_streams
  SET status = 'unsubscribed', updated_at = v_now
  WHERE status IN ('active', 'paused')
    AND public.canonical_email_key(email) = v_key;
  GET DIAGNOSTICS v_nurture = ROW_COUNT;

  UPDATE email_unsubscribe_tokens
  SET used_at = v_now
  WHERE used_at IS NULL
    AND (
      (p_token_id IS NOT NULL AND id = p_token_id)
      OR public.canonical_email_key(email) = v_key
    );
  GET DIAGNOSTICS v_tokens = ROW_COUNT;

  INSERT INTO email_send_log (message_id, template_name, recipient_email, status, error_message, metadata)
  VALUES (
    NULL,
    'system',
    v_email,
    'suppressed',
    'Recipient unsubscribed via unsubscribe_by_email',
    jsonb_build_object('via','unsubscribe_by_email','email_key',v_key)
  );

  RETURN jsonb_build_object(
    'success', true,
    'email', v_email,
    'email_key', v_key,
    'drip_cancelled', v_drip,
    'nurture_cancelled', v_nurture,
    'tokens_used', v_tokens
  );
END;
$$;

-- Only service_role (edge functions) may call these. Supabase also grants
-- EXECUTE on new public functions to anon/authenticated by default.
REVOKE ALL ON FUNCTION public.unsubscribe_by_email(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.unsubscribe_by_email(text, uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unsubscribe_by_email(text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.canonical_email_key(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.canonical_email_key(text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.canonical_email_key(text) TO service_role;
