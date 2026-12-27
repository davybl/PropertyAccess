-- Phase 1 payment, profile, reveal, and moderation hardening.

DO $$
DECLARE
  v_transaction_id_attnum smallint;
  v_checkout_id_attnum smallint;
BEGIN
  SELECT attnum
  INTO v_transaction_id_attnum
  FROM pg_attribute
  WHERE attrelid = 'public.category_passes'::regclass
    AND attname = 'transaction_id'
    AND NOT attisdropped;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_index
    WHERE indrelid = 'public.category_passes'::regclass
      AND indisunique
      AND indisvalid
      AND indpred IS NULL
      AND indnkeyatts = 1
      AND indkey[0] = v_transaction_id_attnum
  ) THEN
    IF EXISTS (
      SELECT transaction_id
      FROM public.category_passes
      GROUP BY transaction_id
      HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION
        'Resolve duplicate category_passes.transaction_id rows before applying Phase 1 hardening.';
    END IF;

    ALTER TABLE public.category_passes
      ADD CONSTRAINT category_passes_transaction_id_key UNIQUE (transaction_id);
  END IF;

  SELECT attnum
  INTO v_checkout_id_attnum
  FROM pg_attribute
  WHERE attrelid = 'public.mpesa_transactions'::regclass
    AND attname = 'checkout_request_id'
    AND NOT attisdropped;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_index
    WHERE indrelid = 'public.mpesa_transactions'::regclass
      AND indisunique
      AND indisvalid
      AND indnkeyatts = 1
      AND indkey[0] = v_checkout_id_attnum
      AND (
        indpred IS NULL
        OR pg_get_expr(indpred, indrelid) = '(checkout_request_id IS NOT NULL)'
      )
  ) THEN
    IF EXISTS (
      SELECT checkout_request_id
      FROM public.mpesa_transactions
      WHERE checkout_request_id IS NOT NULL
      GROUP BY checkout_request_id
      HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION
        'Resolve duplicate non-null mpesa_transactions.checkout_request_id values before applying Phase 1 hardening.';
    END IF;

    CREATE UNIQUE INDEX mpesa_transactions_checkout_request_id_phase1_uidx
      ON public.mpesa_transactions (checkout_request_id)
      WHERE checkout_request_id IS NOT NULL;
  END IF;
END;
$$;

ALTER TABLE public.mpesa_transactions
  DROP CONSTRAINT IF EXISTS mpesa_transactions_status_check;
ALTER TABLE public.mpesa_transactions
  ADD CONSTRAINT mpesa_transactions_status_check
  CHECK (status IN ('initiating', 'pending', 'completed', 'failed', 'cancelled'));

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.notifications
    WHERE reference_id IS NOT NULL
      AND event_key IS NOT NULL
    GROUP BY user_id, type, reference_id, event_key
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Resolve duplicate notification event keys before applying Phase 1 hardening.';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_user_type_reference_event_key_uidx
  ON public.notifications (user_id, type, reference_id, event_key);

ALTER TABLE public.contact_reveals
  DROP CONSTRAINT IF EXISTS contact_reveals_viewing_status_check;
ALTER TABLE public.contact_reveals
  ADD CONSTRAINT contact_reveals_viewing_status_check
  CHECK (
    viewing_status IN (
      'unlocked',
      'contacted',
      'viewing_scheduled',
      'deposit_pending',
      'rented',
      'scheduled',
      'viewed',
      'disputed',
      'refund_approved',
      'pass_extended',
      'resolved'
    )
  );

ALTER TABLE public.listings
  DROP CONSTRAINT IF EXISTS listings_status_check;
ALTER TABLE public.listings
  ADD CONSTRAINT listings_status_check
  CHECK (
    status IN (
      'draft',
      'pending_review',
      'active',
      'paused',
      'occupied',
      'rented',
      'archived'
    )
  );

-- Profile changes that can grant privileges or alter device/KYC decisions now
-- go through authenticated server handlers or the existing SECURITY DEFINER RPC.
REVOKE UPDATE ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS "Users update own profile" ON public.profiles;

-- Reveal state changes are routed through role-checked server handlers.
REVOKE UPDATE ON TABLE public.contact_reveals FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS "Managers update reveal status on own listings"
  ON public.contact_reveals;

-- Managers only edit the listing fields used by their dashboard. Admin-only
-- feature flags are changed by the server-side admin handlers.
REVOKE UPDATE ON TABLE public.listings FROM PUBLIC, anon, authenticated;
GRANT UPDATE (vacant_units, status, updated_at)
  ON TABLE public.listings TO authenticated;
REVOKE INSERT ON TABLE public.listings FROM PUBLIC, anon, authenticated;
GRANT INSERT (
  building_id,
  manager_id,
  category,
  archetype,
  title,
  unit_tag,
  description,
  price_kes,
  deposit_kes,
  deposit_terms,
  vacant_units,
  move_in_availability,
  bedrooms,
  bathrooms,
  area_sqm,
  amenities,
  county,
  neighborhood,
  landmark,
  has_3d_tour,
  tour_360_url,
  concierge_3d_requested,
  concierge_window,
  status
) ON TABLE public.listings TO authenticated;

-- No client flow updates a building after creation; in particular managers
-- must not be able to set the admin-controlled is_verified flag.
REVOKE UPDATE ON TABLE public.buildings FROM PUBLIC, anon, authenticated;
REVOKE INSERT ON TABLE public.buildings FROM PUBLIC, anon, authenticated;
GRANT INSERT (
  manager_id,
  building_code,
  name,
  county,
  neighborhood,
  landmark
) ON TABLE public.buildings TO authenticated;
DROP POLICY IF EXISTS "Managers update own buildings" ON public.buildings;

-- Device records are accessed only by authorize_device_session().
ALTER TABLE public.user_devices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins view all listings" ON public.listings;
CREATE POLICY "Admins view all listings"
  ON public.listings FOR SELECT
  TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Admins view all contact reveals"
  ON public.contact_reveals;
CREATE POLICY "Admins view all contact reveals"
  ON public.contact_reveals FOR SELECT
  TO authenticated
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.complete_mpesa_transaction(
  p_checkout_request_id text,
  p_merchant_request_id text,
  p_receipt text,
  p_amount_kes numeric,
  p_result_code integer,
  p_result_desc text,
  p_pass_duration_days integer DEFAULT 7
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_transaction public.mpesa_transactions%ROWTYPE;
  v_started_at timestamptz;
BEGIN
  IF p_result_code IS NULL THEN
    RAISE EXCEPTION 'A Daraja result code is required.';
  END IF;
  IF p_pass_duration_days IS NULL OR p_pass_duration_days <= 0 THEN
    RAISE EXCEPTION 'Pass duration must be a positive number of days.';
  END IF;

  SELECT *
  INTO v_transaction
  FROM public.mpesa_transactions
  WHERE checkout_request_id = p_checkout_request_id
  FOR UPDATE;

  IF NOT FOUND OR v_transaction.status NOT IN ('pending', 'initiating') THEN
    RETURN jsonb_build_object('outcome', 'ignored');
  END IF;

  IF v_transaction.merchant_request_id IS NOT NULL
    AND v_transaction.merchant_request_id IS DISTINCT FROM p_merchant_request_id
  THEN
    RETURN jsonb_build_object(
      'outcome', 'rejected',
      'reason', 'merchant_request_id_mismatch'
    );
  END IF;

  IF p_result_code = 0 THEN
    IF p_amount_kes IS NOT NULL AND p_amount_kes < v_transaction.amount_kes THEN
      RETURN jsonb_build_object(
        'outcome', 'rejected',
        'reason', 'amount_below_expected'
      );
    END IF;

    v_started_at := now();

    UPDATE public.mpesa_transactions
    SET status = 'completed',
        mpesa_receipt_number = p_receipt,
        result_code = p_result_code,
        result_desc = p_result_desc,
        completed_at = v_started_at
    WHERE id = v_transaction.id;

    INSERT INTO public.category_passes (
      user_id,
      transaction_id,
      category,
      starts_at,
      expires_at
    )
    VALUES (
      v_transaction.user_id,
      v_transaction.id,
      v_transaction.category,
      v_started_at,
      v_started_at + make_interval(days => p_pass_duration_days)
    );

    RETURN jsonb_build_object(
      'outcome', 'completed',
      'transaction_id', v_transaction.id
    );
  END IF;

  UPDATE public.mpesa_transactions
  SET status = CASE WHEN p_result_code = 1032 THEN 'cancelled' ELSE 'failed' END,
      result_code = p_result_code,
      result_desc = p_result_desc
  WHERE id = v_transaction.id;

  RETURN jsonb_build_object(
    'outcome', CASE WHEN p_result_code = 1032 THEN 'cancelled' ELSE 'failed' END,
    'transaction_id', v_transaction.id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.complete_mpesa_transaction(
  text, text, text, numeric, integer, text, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_mpesa_transaction(
  text, text, text, numeric, integer, text, integer
) TO service_role;

CREATE OR REPLACE FUNCTION public.restore_dispute_pass(p_reveal_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_reveal public.contact_reveals%ROWTYPE;
  v_pass public.category_passes%ROWTYPE;
  v_expires_at timestamptz;
BEGIN
  SELECT *
  INTO v_reveal
  FROM public.contact_reveals
  WHERE id = p_reveal_id
  FOR UPDATE;

  IF NOT FOUND OR v_reveal.viewing_status <> 'disputed' THEN
    RETURN jsonb_build_object('outcome', 'ignored');
  END IF;

  SELECT *
  INTO v_pass
  FROM public.category_passes
  WHERE id = v_reveal.pass_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The disputed reveal has no associated category pass.';
  END IF;

  -- reveal_listing_contact counts reveal rows in a rolling 24-hour window and
  -- has no credit ledger. Extend the pass instead of rewriting its audit timestamp.
  v_expires_at := GREATEST(v_pass.expires_at, now()) + interval '24 hours';

  UPDATE public.category_passes
  SET expires_at = v_expires_at
  WHERE id = v_pass.id;

  UPDATE public.contact_reveals
  SET viewing_status = 'pass_extended'
  WHERE id = v_reveal.id;

  UPDATE public.listings
  SET status = 'paused',
      vacant_units = 0,
      updated_at = now()
  WHERE id = v_reveal.listing_id;

  RETURN jsonb_build_object(
    'outcome', 'restored',
    'user_id', v_reveal.user_id,
    'listing_id', v_reveal.listing_id,
    'pass_id', v_pass.id,
    'expires_at', v_expires_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.restore_dispute_pass(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_dispute_pass(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.authorize_device_session(
  p_device_hash text,
  p_device_label text DEFAULT 'Mobile Browser'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_device_count int;
  v_new_token text;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'UNAUTHENTICATED');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext('authorize_device_session'),
    hashtext(v_user_id::text)
  );

  IF NOT EXISTS (
    SELECT 1
    FROM public.user_devices
    WHERE user_id = v_user_id
      AND device_hash = p_device_hash
      AND first_seen_at > now() - interval '30 days'
  ) THEN
    SELECT count(*)
    INTO v_device_count
    FROM public.user_devices
    WHERE user_id = v_user_id
      AND first_seen_at > now() - interval '30 days';

    IF v_device_count >= 3 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'DEVICE_LIMIT_REACHED',
        'message', 'Maximum 3 devices allowed per 30 days to prevent pass sharing.'
      );
    END IF;

    INSERT INTO public.user_devices (
      user_id, device_hash, device_label, first_seen_at, last_active_at
    )
    VALUES (v_user_id, p_device_hash, p_device_label, now(), now())
    ON CONFLICT (user_id, device_hash)
    DO UPDATE SET
      first_seen_at = now(),
      last_active_at = now(),
      device_label = excluded.device_label;
  ELSE
    UPDATE public.user_devices
    SET last_active_at = now()
    WHERE user_id = v_user_id AND device_hash = p_device_hash;
  END IF;

  v_new_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  UPDATE public.profiles
  SET active_session_token = v_new_token,
      session_updated_at = now()
  WHERE id = v_user_id;

  RETURN jsonb_build_object('ok', true, 'session_token', v_new_token);
END;
$function$;

REVOKE ALL ON FUNCTION public.authorize_device_session(text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_device_session(text, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.reveal_listing_contact(
  p_listing_id uuid,
  p_session_token text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_stored_token text;
  v_category text;
  v_pass_id uuid;
  v_daily_count int;
  v_contact record;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'UNAUTHENTICATED');
  END IF;

  SELECT active_session_token
  INTO v_stored_token
  FROM public.profiles
  WHERE id = v_user_id;

  IF v_stored_token IS NULL OR v_stored_token <> p_session_token THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'SESSION_DISPLACED',
      'message', 'Your account was signed in on another phone. Please sign in again.'
    );
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext('reveal_listing_contact'),
    hashtext(v_user_id::text)
  );

  SELECT category
  INTO v_category
  FROM public.listings
  WHERE id = p_listing_id AND status = 'active';

  IF v_category IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'LISTING_NOT_FOUND');
  END IF;

  SELECT id
  INTO v_pass_id
  FROM public.category_passes
  WHERE user_id = v_user_id
    AND category = v_category
    AND expires_at > now()
  ORDER BY expires_at DESC
  LIMIT 1;

  IF v_pass_id IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'PASS_REQUIRED',
      'category', v_category,
      'message', 'Activate a 7-Day Category Pass (KES 200) to unlock contacts.'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.contact_reveals
    WHERE user_id = v_user_id
      AND listing_id = p_listing_id
      AND pass_id = v_pass_id
  ) THEN
    SELECT count(*)
    INTO v_daily_count
    FROM public.contact_reveals
    WHERE user_id = v_user_id
      AND revealed_at > now() - interval '24 hours';

    IF v_daily_count >= 7 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'DAILY_QUOTA_REACHED',
        'message', 'You have used all 7 contact reveals for today. Your quota resets 24 hours after your earliest reveal.'
      );
    END IF;

    INSERT INTO public.contact_reveals (user_id, listing_id, pass_id)
    VALUES (v_user_id, p_listing_id, v_pass_id);
  END IF;

  SELECT caretaker_name, caretaker_role, caretaker_phone, whatsapp_phone
  INTO v_contact
  FROM public.listing_contacts
  WHERE listing_id = p_listing_id;

  RETURN jsonb_build_object(
    'ok', true,
    'caretaker_name', v_contact.caretaker_name,
    'caretaker_role', v_contact.caretaker_role,
    'caretaker_phone', v_contact.caretaker_phone,
    'whatsapp_phone', v_contact.whatsapp_phone,
    'pass_id', v_pass_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.reveal_listing_contact(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reveal_listing_contact(uuid, text)
  TO authenticated;
