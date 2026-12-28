CREATE TABLE IF NOT EXISTS public.platform_pricing_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_key text NOT NULL,
  rule_type text NOT NULL CHECK (rule_type IN ('fixed_kes', 'percentage')),
  value numeric(12, 2) NOT NULL CHECK (value >= 0),
  duration_days integer CHECK (duration_days IS NULL OR duration_days > 0),
  target_partner_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_until timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_until IS NULL OR effective_until > effective_from),
  CHECK (rule_type <> 'percentage' OR value <= 100),
  CHECK (rule_type <> 'fixed_kes' OR value <= 2147483647)
);

CREATE UNIQUE INDEX IF NOT EXISTS platform_pricing_rules_active_scope_uidx
  ON public.platform_pricing_rules (
    rule_key,
    COALESCE(target_partner_id, '00000000-0000-0000-0000-000000000000'::uuid),
    effective_from
  )
  WHERE is_active;
CREATE INDEX IF NOT EXISTS platform_pricing_rules_lookup_idx
  ON public.platform_pricing_rules (rule_key, effective_from DESC)
  WHERE is_active;

CREATE OR REPLACE FUNCTION public.prevent_overlapping_active_pricing_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
BEGIN
  IF NEW.is_active THEN
    PERFORM pg_advisory_xact_lock(
      hashtext('pricing_rule_scope'),
      hashtext(NEW.rule_key || ':' || COALESCE(NEW.target_partner_id::text, 'global'))
    );
  END IF;

  IF NEW.is_active AND EXISTS (
    SELECT 1
    FROM public.platform_pricing_rules AS existing
    WHERE existing.id <> NEW.id
      AND existing.is_active
      AND existing.rule_key = NEW.rule_key
      AND existing.target_partner_id IS NOT DISTINCT FROM NEW.target_partner_id
      AND tstzrange(
        existing.effective_from,
        COALESCE(existing.effective_until, 'infinity'::timestamptz),
        '[)'
      ) && tstzrange(
        NEW.effective_from,
        COALESCE(NEW.effective_until, 'infinity'::timestamptz),
        '[)'
      )
  ) THEN
    RAISE EXCEPTION 'Active pricing rules cannot overlap within the same partner scope.';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS platform_pricing_rules_no_overlap
  ON public.platform_pricing_rules;
CREATE TRIGGER platform_pricing_rules_no_overlap
  BEFORE INSERT OR UPDATE ON public.platform_pricing_rules
  FOR EACH ROW EXECUTE FUNCTION public.prevent_overlapping_active_pricing_rules();

INSERT INTO public.platform_pricing_rules (
  rule_key, rule_type, value, duration_days, effective_from
)
SELECT 'pass_default', 'fixed_kes', 200, 7, now()
WHERE NOT EXISTS (
  SELECT 1
  FROM public.platform_pricing_rules
  WHERE rule_key = 'pass_default' AND is_active
);

CREATE TABLE IF NOT EXISTS public.promo_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code = upper(code)),
  discount_type text NOT NULL CHECK (
    discount_type IN ('percent_off', 'fixed_kes_off', 'free_item', 'bonus_reveal_credits')
  ),
  discount_value numeric(12, 2) NOT NULL CHECK (discount_value >= 0),
  applies_to text NOT NULL CHECK (
    applies_to IN ('category_pass', 'featured_boost', 'vendor_order', 'auction_fee', 'all')
  ),
  target_category text CHECK (
    target_category IS NULL OR target_category IN ('rent', 'buy', 'land', 'auction')
  ),
  target_user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  min_amount_kes integer NOT NULL DEFAULT 0 CHECK (min_amount_kes >= 0),
  max_total_uses integer CHECK (max_total_uses IS NULL OR max_total_uses > 0),
  used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  max_uses_per_user integer NOT NULL DEFAULT 1 CHECK (max_uses_per_user > 0),
  first_time_only boolean NOT NULL DEFAULT false,
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at IS NULL OR expires_at > starts_at),
  CHECK (discount_type <> 'percent_off' OR discount_value <= 100),
  CHECK (
    discount_type <> 'bonus_reveal_credits'
    OR discount_value = trunc(discount_value)
  ),
  CHECK (
    discount_type NOT IN ('fixed_kes_off', 'bonus_reveal_credits')
    OR discount_value <= 2147483647
  )
);

CREATE TABLE IF NOT EXISTS public.promo_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  promo_code_id uuid NOT NULL REFERENCES public.promo_codes(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  transaction_id uuid REFERENCES public.mpesa_transactions(id) ON DELETE SET NULL,
  entity_id text,
  discount_amount_kes integer NOT NULL DEFAULT 0 CHECK (discount_amount_kes >= 0),
  bonus_reveal_credits integer NOT NULL DEFAULT 0 CHECK (bonus_reveal_credits >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (transaction_id IS NOT NULL OR entity_id IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS promo_redemptions_transaction_uidx
  ON public.promo_redemptions (promo_code_id, user_id, transaction_id)
  WHERE transaction_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS promo_redemptions_entity_uidx
  ON public.promo_redemptions (promo_code_id, user_id, entity_id)
  WHERE entity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS promo_redemptions_user_code_idx
  ON public.promo_redemptions (user_id, promo_code_id);

CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  old_value jsonb,
  new_value jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_logs_created_at_idx
  ON public.admin_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_logs_action_idx
  ON public.admin_audit_logs (action, created_at DESC);

CREATE TABLE IF NOT EXISTS public.user_reveal_credits (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  credits integer NOT NULL DEFAULT 0 CHECK (credits >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mpesa_transactions_user_created_idx
  ON public.mpesa_transactions (user_id, created_at DESC);

ALTER TABLE public.mpesa_transactions
  ADD COLUMN IF NOT EXISTS pricing_rule_id uuid
    REFERENCES public.platform_pricing_rules(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS list_amount_kes integer,
  ADD COLUMN IF NOT EXISTS discount_amount_kes integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS final_amount_kes integer,
  ADD COLUMN IF NOT EXISTS promo_code_id uuid
    REFERENCES public.promo_codes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS applied_commission_rate numeric(8, 4),
  ADD COLUMN IF NOT EXISTS commission_amount_kes integer,
  ADD COLUMN IF NOT EXISTS net_partner_kes integer,
  ADD COLUMN IF NOT EXISTS pass_duration_days integer;

ALTER TABLE public.mpesa_transactions
  ADD CONSTRAINT mpesa_transactions_snapshot_amounts_check
  CHECK (
    (list_amount_kes IS NULL OR list_amount_kes >= 0)
    AND discount_amount_kes >= 0
    AND (final_amount_kes IS NULL OR final_amount_kes >= 0)
    AND (commission_amount_kes IS NULL OR commission_amount_kes >= 0)
    AND (net_partner_kes IS NULL OR net_partner_kes >= 0)
    AND (applied_commission_rate IS NULL OR applied_commission_rate BETWEEN 0 AND 100)
    AND (pass_duration_days IS NULL OR pass_duration_days > 0)
  );

CREATE OR REPLACE FUNCTION public.prevent_admin_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
BEGIN
  RAISE EXCEPTION 'Admin audit log entries are immutable.';
END;
$function$;

DROP TRIGGER IF EXISTS admin_audit_logs_immutable ON public.admin_audit_logs;
CREATE TRIGGER admin_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_admin_audit_log_mutation();

CREATE OR REPLACE FUNCTION public.prevent_mpesa_snapshot_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
BEGIN
  IF ROW(
    NEW.pricing_rule_id,
    NEW.list_amount_kes,
    NEW.discount_amount_kes,
    NEW.final_amount_kes,
    NEW.promo_code_id,
    NEW.applied_commission_rate,
    NEW.commission_amount_kes,
    NEW.net_partner_kes,
    NEW.pass_duration_days
  ) IS DISTINCT FROM ROW(
    OLD.pricing_rule_id,
    OLD.list_amount_kes,
    OLD.discount_amount_kes,
    OLD.final_amount_kes,
    OLD.promo_code_id,
    OLD.applied_commission_rate,
    OLD.commission_amount_kes,
    OLD.net_partner_kes,
    OLD.pass_duration_days
  ) THEN
    RAISE EXCEPTION 'M-Pesa checkout pricing snapshots are immutable.';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS mpesa_transactions_snapshot_immutable
  ON public.mpesa_transactions;
CREATE TRIGGER mpesa_transactions_snapshot_immutable
  BEFORE UPDATE ON public.mpesa_transactions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_mpesa_snapshot_update();

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS strikes integer NOT NULL DEFAULT 0
    CHECK (strikes >= 0),
  ADD COLUMN IF NOT EXISTS is_suspended boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS suspension_reason text;

ALTER TABLE public.listings
  ADD COLUMN IF NOT EXISTS capture_status text;

UPDATE public.listings
SET capture_status = 'requested'
WHERE concierge_3d_requested = true AND capture_status IS NULL;

UPDATE public.listings
SET capture_status = 'not_requested'
WHERE capture_status IS NULL;

ALTER TABLE public.listings
  ALTER COLUMN capture_status SET DEFAULT 'not_requested',
  ALTER COLUMN capture_status SET NOT NULL;

ALTER TABLE public.listings
  ADD CONSTRAINT listings_capture_status_check
  CHECK (capture_status IN ('not_requested', 'requested', 'scheduled', 'shot', 'published'));

CREATE INDEX IF NOT EXISTS listings_capture_queue_idx
  ON public.listings (capture_status, created_at DESC)
  WHERE capture_status <> 'not_requested';

CREATE OR REPLACE FUNCTION public.sync_listing_capture_request()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.capture_status := CASE
      WHEN NEW.concierge_3d_requested THEN 'requested'
      ELSE 'not_requested'
    END;
  ELSIF NEW.concierge_3d_requested AND NOT OLD.concierge_3d_requested THEN
    NEW.capture_status := 'requested';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS listings_sync_capture_request ON public.listings;
CREATE TRIGGER listings_sync_capture_request
  BEFORE INSERT OR UPDATE OF concierge_3d_requested ON public.listings
  FOR EACH ROW EXECUTE FUNCTION public.sync_listing_capture_request();

ALTER TABLE public.platform_pricing_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promo_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_reveal_credits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.platform_pricing_rules, public.promo_codes,
  public.promo_redemptions, public.admin_audit_logs, public.user_reveal_credits
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.platform_pricing_rules, public.promo_codes,
  public.promo_redemptions, public.admin_audit_logs TO authenticated;

CREATE POLICY "Admins read pricing rules"
  ON public.platform_pricing_rules FOR SELECT TO authenticated
  USING (public.is_admin());
CREATE POLICY "Admins read promo codes"
  ON public.promo_codes FOR SELECT TO authenticated
  USING (public.is_admin());
CREATE POLICY "Admins read promo redemptions"
  ON public.promo_redemptions FOR SELECT TO authenticated
  USING (public.is_admin());
CREATE POLICY "Admins read audit logs"
  ON public.admin_audit_logs FOR SELECT TO authenticated
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.quote_category_pass(
  p_user_id uuid,
  p_category text,
  p_partner_id uuid,
  p_promo_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_rule public.platform_pricing_rules%ROWTYPE;
  v_promo public.promo_codes%ROWTYPE;
  v_key text;
  v_list integer;
  v_discount integer := 0;
  v_duration integer;
  v_now timestamptz := now();
BEGIN
  IF p_category NOT IN ('rent', 'buy', 'land', 'auction') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Invalid category.');
  END IF;

  v_key := 'pass_' || p_category;
  SELECT *
  INTO v_rule
  FROM public.platform_pricing_rules
  WHERE rule_key IN (v_key, 'pass_default')
    AND is_active
    AND effective_from <= v_now
    AND (effective_until IS NULL OR effective_until > v_now)
    AND (target_partner_id IS NULL OR target_partner_id = p_partner_id)
  ORDER BY
    (target_partner_id = p_partner_id) DESC,
    (rule_key = v_key) DESC,
    effective_from DESC
  LIMIT 1;

  IF NOT FOUND OR v_rule.rule_type <> 'fixed_kes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Pass pricing is not configured.');
  END IF;

  v_list := round(v_rule.value)::integer;
  v_duration := COALESCE(v_rule.duration_days, 7);
  IF v_list < 0 OR v_duration <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Pass pricing is invalid.');
  END IF;

  IF p_promo_code IS NOT NULL AND btrim(p_promo_code) <> '' THEN
    SELECT *
    INTO v_promo
    FROM public.promo_codes
    WHERE code = upper(btrim(p_promo_code));

    IF NOT FOUND OR NOT v_promo.is_active
      OR v_promo.starts_at > v_now
      OR (v_promo.expires_at IS NOT NULL AND v_promo.expires_at <= v_now)
      OR (v_promo.max_total_uses IS NOT NULL AND v_promo.used_count >= v_promo.max_total_uses)
      OR (v_promo.target_user_id IS NOT NULL AND v_promo.target_user_id <> p_user_id)
      OR (v_promo.target_category IS NOT NULL AND v_promo.target_category <> p_category)
      OR v_promo.applies_to NOT IN ('category_pass', 'all')
      OR v_list < v_promo.min_amount_kes
    THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Promo code is invalid or unavailable.');
    END IF;

    IF (
      SELECT count(*)
      FROM public.promo_redemptions
      WHERE promo_code_id = v_promo.id AND user_id = p_user_id
    ) >= v_promo.max_uses_per_user THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Promo code usage limit reached.');
    END IF;

    IF v_promo.first_time_only AND (
      EXISTS (
        SELECT 1 FROM public.category_passes WHERE user_id = p_user_id
      )
      OR EXISTS (
        SELECT 1
        FROM public.mpesa_transactions
        WHERE user_id = p_user_id
          AND category = p_category
          AND status IN ('initiating', 'pending', 'completed')
      )
    ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Promo code is for first-time pass buyers.');
    END IF;

    CASE v_promo.discount_type
      WHEN 'percent_off' THEN
        v_discount := round(v_list * v_promo.discount_value / 100)::integer;
      WHEN 'fixed_kes_off' THEN
        v_discount := LEAST(v_list, round(v_promo.discount_value)::integer);
      WHEN 'free_item' THEN
        v_discount := v_list;
      WHEN 'bonus_reveal_credits' THEN
        v_discount := 0;
    END CASE;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'pricing_rule_id', v_rule.id,
    'promo_code_id', CASE WHEN v_promo.id IS NULL THEN NULL ELSE v_promo.id END,
    'list_amount_kes', v_list,
    'discount_amount_kes', v_discount,
    'final_amount_kes', v_list - v_discount,
    'duration_days', v_duration,
    'bonus_reveal_credits', CASE
      WHEN v_promo.discount_type = 'bonus_reveal_credits'
      THEN v_promo.discount_value::integer
      ELSE 0
    END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_category_pass_checkout(
  p_user_id uuid,
  p_listing_id uuid,
  p_category text,
  p_phone_number text,
  p_promo_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_quote jsonb;
  v_user_id uuid := p_user_id;
  v_transaction public.mpesa_transactions%ROWTYPE;
  v_promo_id uuid;
  v_partner_id uuid;
  v_listing_category text;
  v_bonus integer := 0;
  v_final integer;
BEGIN
  IF p_listing_id IS NOT NULL THEN
    SELECT manager_id, category
    INTO v_partner_id, v_listing_category
    FROM public.listings
    WHERE id = p_listing_id AND status = 'active';

    IF NOT FOUND OR v_listing_category <> p_category THEN
      RETURN jsonb_build_object('outcome', 'invalid_listing');
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext('mpesa_checkout_rate_limit'),
    hashtext(v_user_id::text)
  );

  IF EXISTS (
    SELECT 1
    FROM public.category_passes
    WHERE user_id = v_user_id
      AND category = p_category
      AND expires_at > now()
  ) THEN
    RETURN jsonb_build_object('outcome', 'already_has_pass');
  END IF;

  IF (
    SELECT count(*)
    FROM public.mpesa_transactions
    WHERE user_id = v_user_id
      AND created_at >= now() - interval '5 minutes'
  ) >= 3 THEN
    RETURN jsonb_build_object('outcome', 'rate_limited');
  END IF;

  v_quote := public.quote_category_pass(v_user_id, p_category, v_partner_id, p_promo_code);
  IF NOT COALESCE((v_quote->>'ok')::boolean, false) THEN
    RETURN jsonb_build_object(
      'outcome', CASE
        WHEN p_promo_code IS NOT NULL AND btrim(p_promo_code) <> ''
        THEN 'invalid_promo'
        ELSE 'pricing_unavailable'
      END,
      'error', COALESCE(v_quote->>'error', 'Pass pricing is unavailable.')
    );
  END IF;

  v_promo_id := nullif(v_quote->>'promo_code_id', '')::uuid;
  IF v_promo_id IS NOT NULL THEN
    PERFORM 1
    FROM public.promo_codes
    WHERE id = v_promo_id
    FOR UPDATE;

    v_quote := public.quote_category_pass(v_user_id, p_category, v_partner_id, p_promo_code);
    IF NOT COALESCE((v_quote->>'ok')::boolean, false)
      OR nullif(v_quote->>'promo_code_id', '')::uuid IS DISTINCT FROM v_promo_id
    THEN
      RETURN jsonb_build_object(
        'outcome', 'invalid_promo',
        'error', COALESCE(v_quote->>'error', 'Promo code changed during checkout.')
      );
    END IF;

    UPDATE public.promo_codes
    SET used_count = used_count + 1
    WHERE id = v_promo_id
      AND (max_total_uses IS NULL OR used_count < max_total_uses);

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'invalid_promo', 'error', 'Promo code usage limit reached.');
    END IF;
  END IF;

  v_final := (v_quote->>'final_amount_kes')::integer;
  v_bonus := COALESCE((v_quote->>'bonus_reveal_credits')::integer, 0);

  INSERT INTO public.mpesa_transactions (
    user_id,
    listing_id,
    category,
    phone_number,
    amount_kes,
    status,
    completed_at,
    pricing_rule_id,
    list_amount_kes,
    discount_amount_kes,
    final_amount_kes,
    promo_code_id,
    pass_duration_days
  )
  VALUES (
    v_user_id,
    p_listing_id,
    p_category,
    p_phone_number,
    v_final,
    CASE WHEN v_final = 0 THEN 'completed' ELSE 'initiating' END,
    CASE WHEN v_final = 0 THEN now() ELSE NULL END,
    (v_quote->>'pricing_rule_id')::uuid,
    (v_quote->>'list_amount_kes')::integer,
    (v_quote->>'discount_amount_kes')::integer,
    v_final,
    v_promo_id,
    (v_quote->>'duration_days')::integer
  )
  RETURNING * INTO v_transaction;

  IF v_promo_id IS NOT NULL THEN
    INSERT INTO public.promo_redemptions (
      promo_code_id,
      user_id,
      transaction_id,
      discount_amount_kes,
      bonus_reveal_credits
    )
    VALUES (
      v_promo_id,
      v_user_id,
      v_transaction.id,
      (v_quote->>'discount_amount_kes')::integer,
      v_bonus
    );
  END IF;

  IF v_final = 0 THEN
    INSERT INTO public.category_passes (
      user_id, transaction_id, category, starts_at, expires_at
    )
    VALUES (
      v_user_id,
      v_transaction.id,
      p_category,
      now(),
      now() + make_interval(days => (v_quote->>'duration_days')::integer)
    );

    IF v_bonus > 0 THEN
      INSERT INTO public.user_reveal_credits (user_id, credits, updated_at)
      VALUES (v_user_id, v_bonus, now())
      ON CONFLICT (user_id) DO UPDATE
      SET credits = public.user_reveal_credits.credits + EXCLUDED.credits,
          updated_at = now();
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'outcome', CASE WHEN v_final = 0 THEN 'free' ELSE 'created' END,
    'transaction_id', v_transaction.id,
    'pricing_rule_id', v_quote->>'pricing_rule_id',
    'list_amount_kes', (v_quote->>'list_amount_kes')::integer,
    'discount_amount_kes', (v_quote->>'discount_amount_kes')::integer,
    'final_amount_kes', v_final,
    'duration_days', (v_quote->>'duration_days')::integer
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_category_pass_promo(p_transaction_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_transaction public.mpesa_transactions%ROWTYPE;
  v_redemption public.promo_redemptions%ROWTYPE;
BEGIN
  SELECT * INTO v_transaction
  FROM public.mpesa_transactions
  WHERE id = p_transaction_id
  FOR UPDATE;

  IF NOT FOUND OR v_transaction.status NOT IN ('initiating', 'failed', 'cancelled') THEN
    RETURN jsonb_build_object('outcome', 'ignored');
  END IF;

  SELECT * INTO v_redemption
  FROM public.promo_redemptions
  WHERE transaction_id = p_transaction_id
  FOR UPDATE;

  IF FOUND THEN
    DELETE FROM public.promo_redemptions WHERE id = v_redemption.id;
    UPDATE public.promo_codes
    SET used_count = GREATEST(0, used_count - 1)
    WHERE id = v_redemption.promo_code_id;
  END IF;

  RETURN jsonb_build_object('outcome', 'released');
END;
$function$;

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
  v_expected_amount integer;
  v_duration integer;
  v_bonus integer;
BEGIN
  IF p_result_code IS NULL THEN
    RAISE EXCEPTION 'A Daraja result code is required.';
  END IF;

  SELECT * INTO v_transaction
  FROM public.mpesa_transactions
  WHERE checkout_request_id = p_checkout_request_id
  FOR UPDATE;

  IF NOT FOUND OR v_transaction.status NOT IN ('pending', 'initiating') THEN
    RETURN jsonb_build_object('outcome', 'ignored');
  END IF;

  IF v_transaction.merchant_request_id IS NOT NULL
    AND v_transaction.merchant_request_id IS DISTINCT FROM p_merchant_request_id
  THEN
    RETURN jsonb_build_object('outcome', 'rejected', 'reason', 'merchant_request_id_mismatch');
  END IF;

  IF p_result_code = 0 THEN
    v_expected_amount := COALESCE(v_transaction.final_amount_kes, v_transaction.amount_kes);
    IF p_amount_kes IS NULL OR p_amount_kes < v_expected_amount THEN
      RETURN jsonb_build_object(
        'outcome', 'rejected',
        'reason', CASE WHEN p_amount_kes IS NULL THEN 'amount_missing' ELSE 'amount_below_expected' END
      );
    END IF;

    v_started_at := now();
    v_duration := COALESCE(v_transaction.pass_duration_days, p_pass_duration_days, 7);
    IF v_duration <= 0 THEN
      RAISE EXCEPTION 'Pass duration must be a positive number of days.';
    END IF;

    UPDATE public.mpesa_transactions
    SET status = 'completed',
        mpesa_receipt_number = p_receipt,
        result_code = p_result_code,
        result_desc = p_result_desc,
        completed_at = v_started_at
    WHERE id = v_transaction.id;

    INSERT INTO public.category_passes (
      user_id, transaction_id, category, starts_at, expires_at
    )
    VALUES (
      v_transaction.user_id,
      v_transaction.id,
      v_transaction.category,
      v_started_at,
      v_started_at + make_interval(days => v_duration)
    );

    SELECT bonus_reveal_credits
    INTO v_bonus
    FROM public.promo_redemptions
    WHERE transaction_id = v_transaction.id;

    IF COALESCE(v_bonus, 0) > 0 THEN
      INSERT INTO public.user_reveal_credits (user_id, credits, updated_at)
      VALUES (v_transaction.user_id, v_bonus, now())
      ON CONFLICT (user_id) DO UPDATE
      SET credits = public.user_reveal_credits.credits + EXCLUDED.credits,
          updated_at = now();
    END IF;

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

  PERFORM public.release_category_pass_promo(v_transaction.id);

  RETURN jsonb_build_object(
    'outcome', CASE WHEN p_result_code = 1032 THEN 'cancelled' ELSE 'failed' END,
    'transaction_id', v_transaction.id
  );
END;
$function$;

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
  v_daily_count integer;
  v_credits integer := 0;
  v_contact record;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'UNAUTHENTICATED');
  END IF;

  SELECT active_session_token INTO v_stored_token
  FROM public.profiles WHERE id = v_user_id;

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

  SELECT category INTO v_category
  FROM public.listings
  WHERE id = p_listing_id AND status = 'active';

  IF v_category IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'LISTING_NOT_FOUND');
  END IF;

  SELECT id INTO v_pass_id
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
      'message', 'Activate a category pass to unlock contacts.'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.contact_reveals
    WHERE user_id = v_user_id AND listing_id = p_listing_id AND pass_id = v_pass_id
  ) THEN
    SELECT count(*) INTO v_daily_count
    FROM public.contact_reveals
    WHERE user_id = v_user_id
      AND revealed_at > now() - interval '24 hours';

    IF v_daily_count >= 7 THEN
      SELECT credits INTO v_credits
      FROM public.user_reveal_credits
      WHERE user_id = v_user_id
      FOR UPDATE;

      IF COALESCE(v_credits, 0) < 1 THEN
        RETURN jsonb_build_object(
          'ok', false,
          'error', 'DAILY_QUOTA_REACHED',
          'message', 'You have used all 7 contact reveals for today. Your quota resets 24 hours after your earliest reveal.'
        );
      END IF;

      UPDATE public.user_reveal_credits
      SET credits = credits - 1, updated_at = now()
      WHERE user_id = v_user_id;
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

CREATE OR REPLACE FUNCTION public.admin_revenue_summary()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT jsonb_build_object(
    'gross_collected_kes',
    COALESCE((
      SELECT sum(COALESCE(final_amount_kes, amount_kes))
      FROM public.mpesa_transactions
      WHERE status = 'completed'
    ), 0),
    'discounts_given_kes',
    COALESCE((
      SELECT sum(discount_amount_kes)
      FROM public.mpesa_transactions
      WHERE status = 'completed'
    ), 0),
    'credits_issued',
    COALESCE((
      SELECT sum(redemption.bonus_reveal_credits)
      FROM public.promo_redemptions AS redemption
      JOIN public.mpesa_transactions AS tx
        ON tx.id = redemption.transaction_id
      WHERE tx.status = 'completed'
    ), 0),
    'active_passes',
    (SELECT count(*) FROM public.category_passes WHERE expires_at > now())
  );
$function$;

REVOKE ALL ON FUNCTION public.quote_category_pass(uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quote_category_pass(uuid, text, uuid, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.create_category_pass_checkout(uuid, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_category_pass_checkout(uuid, uuid, text, text, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.release_category_pass_promo(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_category_pass_promo(uuid)
  TO service_role;
REVOKE ALL ON FUNCTION public.complete_mpesa_transaction(text, text, text, numeric, integer, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_mpesa_transaction(text, text, text, numeric, integer, text, integer)
  TO service_role;
REVOKE ALL ON FUNCTION public.reveal_listing_contact(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reveal_listing_contact(uuid, text)
  TO authenticated;
REVOKE ALL ON FUNCTION public.admin_revenue_summary()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_revenue_summary()
  TO service_role;
