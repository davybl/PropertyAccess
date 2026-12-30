-- Phase 3A: manager subscriptions, portfolio operations, and caretaker support.
-- Private workspace reads/writes are served by role-checked server routes.

INSERT INTO public.platform_pricing_rules (
  rule_key, rule_type, value, duration_days, effective_from
)
SELECT seed.rule_key, 'fixed_kes', seed.value, 30, now()
FROM (VALUES
  ('manager_lite_monthly', 700::numeric),
  ('manager_portfolio_monthly', 1500::numeric),
  ('manager_agency_monthly', 3000::numeric)
) AS seed(rule_key, value)
WHERE NOT EXISTS (
  SELECT 1
  FROM public.platform_pricing_rules AS current_rule
  WHERE current_rule.rule_key = seed.rule_key
    AND current_rule.target_partner_id IS NULL
    AND current_rule.is_active
);

ALTER TABLE public.promo_codes
  DROP CONSTRAINT IF EXISTS promo_codes_applies_to_check;
ALTER TABLE public.promo_codes
  ADD CONSTRAINT promo_codes_applies_to_check
  CHECK (applies_to IN (
    'category_pass',
    'featured_boost',
    'vendor_order',
    'auction_fee',
    'manager_subscription',
    'all'
  ));

ALTER TABLE public.mpesa_transactions
  ADD COLUMN IF NOT EXISTS checkout_type text NOT NULL DEFAULT 'pass',
  ADD COLUMN IF NOT EXISTS subscription_tier text;

ALTER TABLE public.mpesa_transactions
  DROP CONSTRAINT IF EXISTS mpesa_transactions_checkout_type_check,
  DROP CONSTRAINT IF EXISTS mpesa_transactions_subscription_tier_check;
ALTER TABLE public.mpesa_transactions
  ADD CONSTRAINT mpesa_transactions_checkout_type_check
    CHECK (checkout_type IN ('pass', 'manager_subscription')),
  ADD CONSTRAINT mpesa_transactions_subscription_tier_check
    CHECK (subscription_tier IS NULL OR subscription_tier IN ('lite', 'portfolio', 'agency'));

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
    NEW.pass_duration_days,
    NEW.checkout_type,
    NEW.subscription_tier
  ) IS DISTINCT FROM ROW(
    OLD.pricing_rule_id,
    OLD.list_amount_kes,
    OLD.discount_amount_kes,
    OLD.final_amount_kes,
    OLD.promo_code_id,
    OLD.applied_commission_rate,
    OLD.commission_amount_kes,
    OLD.net_partner_kes,
    OLD.pass_duration_days,
    OLD.checkout_type,
    OLD.subscription_tier
  ) THEN
    RAISE EXCEPTION 'M-Pesa checkout pricing snapshots are immutable.';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TABLE IF NOT EXISTS public.manager_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  manager_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tier text NOT NULL CHECK (tier IN ('lite', 'portfolio', 'agency')),
  status text NOT NULL CHECK (status IN ('active', 'grace', 'expired')),
  max_properties integer CHECK (max_properties IS NULL OR max_properties > 0),
  max_units integer NOT NULL CHECK (max_units > 0),
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  grace_ends_at timestamptz NOT NULL,
  mpesa_transaction_id uuid UNIQUE
    REFERENCES public.mpesa_transactions(id) ON DELETE SET NULL,
  payment_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (grace_ends_at = expires_at + interval '14 days')
);

CREATE UNIQUE INDEX IF NOT EXISTS manager_subscriptions_current_manager_uidx
  ON public.manager_subscriptions (manager_id)
  WHERE status IN ('active', 'grace');
CREATE INDEX IF NOT EXISTS manager_subscriptions_manager_expiry_idx
  ON public.manager_subscriptions (manager_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS public.manager_properties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  manager_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  property_name text NOT NULL CHECK (length(btrim(property_name)) > 0),
  location text NOT NULL CHECK (length(btrim(location)) > 0),
  property_code text UNIQUE
    CHECK (property_code IS NULL OR property_code ~ '^[A-Z0-9-]{4,16}$'),
  rent_payment_instructions text NOT NULL
    CHECK (length(btrim(rent_payment_instructions)) > 0),
  caretaker_name text,
  caretaker_phone text,
  caretaker_pin_hash text,
  caretaker_failed_attempts integer NOT NULL DEFAULT 0
    CHECK (caretaker_failed_attempts >= 0),
  caretaker_locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS manager_properties_manager_created_idx
  ON public.manager_properties (manager_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.property_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  manager_property_id uuid NOT NULL
    REFERENCES public.manager_properties(id) ON DELETE CASCADE,
  listing_id uuid REFERENCES public.listings(id) ON DELETE SET NULL,
  unit_label text NOT NULL CHECK (length(btrim(unit_label)) > 0),
  unit_type text NOT NULL CHECK (unit_type IN (
    'Bedsitter',
    'Single Room',
    '1-Bedroom',
    '2-Bedroom',
    '3-Bedroom',
    'Studio',
    'Commercial/Shop',
    'Other'
  )),
  monthly_rent_kes integer NOT NULL DEFAULT 0 CHECK (monthly_rent_kes >= 0),
  deposit_kes integer NOT NULL DEFAULT 0 CHECK (deposit_kes >= 0),
  default_garbage_fee_kes integer NOT NULL DEFAULT 0
    CHECK (default_garbage_fee_kes >= 0),
  water_rate_per_unit_kes integer NOT NULL DEFAULT 0
    CHECK (water_rate_per_unit_kes >= 0),
  status text NOT NULL DEFAULT 'vacant'
    CHECK (status IN ('vacant', 'occupied', 'notice')),
  vacancy_flagged_by_caretaker boolean NOT NULL DEFAULT false,
  tenant_name text,
  tenant_phone text,
  move_in_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS property_units_property_label_uidx
  ON public.property_units (manager_property_id, lower(unit_label));
CREATE INDEX IF NOT EXISTS property_units_property_status_idx
  ON public.property_units (manager_property_id, status);
CREATE INDEX IF NOT EXISTS property_units_listing_idx
  ON public.property_units (listing_id)
  WHERE listing_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.unit_monthly_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id uuid NOT NULL REFERENCES public.property_units(id) ON DELETE CASCADE,
  billing_month text NOT NULL
    CHECK (billing_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  rent_due_kes integer NOT NULL DEFAULT 0 CHECK (rent_due_kes >= 0),
  water_prev_reading numeric(12, 3) NOT NULL DEFAULT 0
    CHECK (water_prev_reading >= 0),
  water_curr_reading numeric(12, 3) NOT NULL DEFAULT 0
    CHECK (water_curr_reading >= 0),
  water_charge_kes integer NOT NULL DEFAULT 0 CHECK (water_charge_kes >= 0),
  garbage_fee_kes integer NOT NULL DEFAULT 0 CHECK (garbage_fee_kes >= 0),
  other_charges_kes integer NOT NULL DEFAULT 0 CHECK (other_charges_kes >= 0),
  arrears_carried_forward_kes integer NOT NULL DEFAULT 0
    CHECK (arrears_carried_forward_kes >= 0),
  total_due_kes integer NOT NULL DEFAULT 0 CHECK (total_due_kes >= 0),
  amount_paid_kes integer NOT NULL DEFAULT 0 CHECK (amount_paid_kes >= 0),
  balance_kes integer NOT NULL DEFAULT 0 CHECK (balance_kes >= 0),
  status text NOT NULL DEFAULT 'unpaid'
    CHECK (status IN ('unpaid', 'partial', 'paid')),
  mpesa_ref text,
  paid_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (unit_id, billing_month)
);
CREATE INDEX IF NOT EXISTS unit_monthly_ledger_month_idx
  ON public.unit_monthly_ledger (billing_month, status);

CREATE TABLE IF NOT EXISTS public.unit_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id uuid NOT NULL REFERENCES public.property_units(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (length(btrim(category)) BETWEEN 2 AND 60),
  title text NOT NULL CHECK (length(btrim(title)) > 0),
  description text NOT NULL DEFAULT '',
  who_pays text NOT NULL DEFAULT 'shared'
    CHECK (who_pays IN ('landlord', 'tenant', 'shared')),
  repair_cost_kes integer NOT NULL DEFAULT 0 CHECK (repair_cost_kes >= 0),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_progress', 'resolved')),
  before_photo_url text,
  after_photo_url text,
  reported_by text NOT NULL CHECK (reported_by IN ('manager', 'caretaker')),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS unit_issues_unit_created_idx
  ON public.unit_issues (unit_id, created_at DESC);
CREATE INDEX IF NOT EXISTS unit_issues_open_status_idx
  ON public.unit_issues (status, created_at DESC)
  WHERE status <> 'resolved';

CREATE OR REPLACE FUNCTION public.current_manager_workspace_is_active()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.manager_subscriptions AS subscription
    WHERE subscription.manager_id = auth.uid()
      AND subscription.status = 'active'
      AND now() < subscription.expires_at
  );
$function$;
REVOKE ALL ON FUNCTION public.current_manager_workspace_is_active()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_manager_workspace_is_active()
  TO authenticated;

CREATE OR REPLACE FUNCTION public.current_user_is_manager()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS profile
    WHERE profile.id = auth.uid()
      AND profile.role = 'manager'
  );
$function$;
REVOKE ALL ON FUNCTION public.current_user_is_manager()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_is_manager()
  TO authenticated;

CREATE OR REPLACE FUNCTION public.current_user_owns_listing(p_listing_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.listings AS listing
    WHERE listing.id = p_listing_id
      AND listing.manager_id = auth.uid()
  );
$function$;
REVOKE ALL ON FUNCTION public.current_user_owns_listing(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_owns_listing(uuid)
  TO authenticated;

DROP POLICY IF EXISTS manager_workspace_active_listing_insert ON public.listings;
DROP POLICY IF EXISTS manager_workspace_active_listing_update ON public.listings;
DROP POLICY IF EXISTS manager_workspace_active_building_insert ON public.buildings;
DROP POLICY IF EXISTS manager_workspace_active_contact_insert ON public.listing_contacts;
DROP POLICY IF EXISTS manager_workspace_active_contact_update ON public.listing_contacts;
DROP POLICY IF EXISTS manager_workspace_active_contact_delete ON public.listing_contacts;
DROP POLICY IF EXISTS manager_workspace_active_media_insert ON public.listing_media;
DROP POLICY IF EXISTS manager_workspace_active_media_update ON public.listing_media;
DROP POLICY IF EXISTS manager_workspace_active_media_delete ON public.listing_media;
DROP POLICY IF EXISTS manager_workspace_active_listing_media_objects ON storage.objects;
DROP POLICY IF EXISTS manager_workspace_active_listing_media_objects_update ON storage.objects;
DROP POLICY IF EXISTS manager_workspace_active_listing_media_objects_delete ON storage.objects;

CREATE OR REPLACE FUNCTION public.set_manager_workspace_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS manager_subscriptions_set_updated_at ON public.manager_subscriptions;
CREATE TRIGGER manager_subscriptions_set_updated_at
  BEFORE UPDATE ON public.manager_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.set_manager_workspace_updated_at();
DROP TRIGGER IF EXISTS manager_properties_set_updated_at ON public.manager_properties;
CREATE TRIGGER manager_properties_set_updated_at
  BEFORE UPDATE ON public.manager_properties
  FOR EACH ROW EXECUTE FUNCTION public.set_manager_workspace_updated_at();
DROP TRIGGER IF EXISTS property_units_set_updated_at ON public.property_units;
CREATE TRIGGER property_units_set_updated_at
  BEFORE UPDATE ON public.property_units
  FOR EACH ROW EXECUTE FUNCTION public.set_manager_workspace_updated_at();
DROP TRIGGER IF EXISTS unit_monthly_ledger_set_updated_at ON public.unit_monthly_ledger;
CREATE TRIGGER unit_monthly_ledger_set_updated_at
  BEFORE UPDATE ON public.unit_monthly_ledger
  FOR EACH ROW EXECUTE FUNCTION public.set_manager_workspace_updated_at();
DROP TRIGGER IF EXISTS unit_issues_set_updated_at ON public.unit_issues;
CREATE TRIGGER unit_issues_set_updated_at
  BEFORE UPDATE ON public.unit_issues
  FOR EACH ROW EXECUTE FUNCTION public.set_manager_workspace_updated_at();

ALTER TABLE public.manager_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manager_properties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.property_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unit_monthly_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unit_issues ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.manager_subscriptions, public.manager_properties,
  public.property_units, public.unit_monthly_ledger, public.unit_issues
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.manager_subscriptions, public.manager_properties,
  public.property_units, public.unit_monthly_ledger, public.unit_issues
  TO service_role;

COMMENT ON TABLE public.manager_subscriptions IS
  'Private subscription state; read and write through role-checked manager server APIs.';
COMMENT ON TABLE public.manager_properties IS
  'Private manager property portfolio; rent instructions are owner-provided, never a PropertyAccess Till default.';
COMMENT ON COLUMN public.manager_properties.caretaker_pin_hash IS
  'Salted scrypt value only; plaintext caretaker PINs must never be stored.';

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'manager-issue-photos',
  'manager-issue-photos',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 5242880,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Managers read own manager issue photos" ON storage.objects;
CREATE POLICY "Managers read own manager issue photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'manager-issue-photos'
    AND split_part(name, '/', 1) = auth.uid()::text
  );

CREATE OR REPLACE FUNCTION public.record_caretaker_pin_failure(p_property_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_attempts integer;
  v_locked_until timestamptz;
BEGIN
  UPDATE public.manager_properties
  SET caretaker_failed_attempts = caretaker_failed_attempts + 1,
      caretaker_locked_until = CASE
        WHEN caretaker_failed_attempts + 1 >= 5 THEN now() + interval '15 minutes'
        ELSE caretaker_locked_until
      END
  WHERE id = p_property_id
  RETURNING caretaker_failed_attempts, caretaker_locked_until
  INTO v_attempts, v_locked_until;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'property_not_found');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'attempts', v_attempts,
    'locked_until', v_locked_until
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.manager_publish_unit(
  p_manager_id uuid,
  p_unit_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_unit public.property_units%ROWTYPE;
  v_property public.manager_properties%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_listing_id uuid;
  v_county text;
  v_neighborhood text;
  v_archetype text;
  v_bedrooms integer;
BEGIN
  SELECT * INTO v_unit
  FROM public.property_units
  WHERE id = p_unit_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unit_not_found');
  END IF;

  SELECT * INTO v_property
  FROM public.manager_properties
  WHERE id = v_unit.manager_property_id
    AND manager_id = p_manager_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unit_not_owned');
  END IF;
  IF v_unit.status <> 'vacant' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unit_not_vacant');
  END IF;

  IF v_unit.listing_id IS NOT NULL THEN
    UPDATE public.listings
    SET status = 'active',
        vacant_units = 1,
        updated_at = now()
    WHERE id = v_unit.listing_id
      AND manager_id = p_manager_id
    RETURNING id INTO v_listing_id;
    IF v_listing_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'linked_listing_unavailable');
    END IF;
  ELSE
    SELECT * INTO v_profile
    FROM public.profiles
    WHERE id = p_manager_id;

    IF COALESCE(NULLIF(btrim(v_property.caretaker_phone), ''), NULLIF(btrim(v_profile.phone_number), '')) IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'caretaker_contact_required');
    END IF;

    IF position(',' in v_property.location) > 0 THEN
      v_county := NULLIF(btrim(split_part(v_property.location, ',', 1)), '');
      v_neighborhood := NULLIF(btrim(substring(v_property.location from position(',' in v_property.location) + 1)), '');
    ELSE
      v_county := 'Nairobi';
      v_neighborhood := btrim(v_property.location);
    END IF;
    v_county := COALESCE(v_county, 'Nairobi');
    v_neighborhood := COALESCE(v_neighborhood, btrim(v_property.location));

    v_archetype := CASE
      WHEN v_unit.unit_type = 'Bedsitter' THEN 'bedsitter'
      WHEN v_unit.unit_type = 'Commercial/Shop' THEN 'apartment'
      ELSE 'apartment'
    END;
    v_bedrooms := CASE
      WHEN v_unit.unit_type = '1-Bedroom' THEN 1
      WHEN v_unit.unit_type = '2-Bedroom' THEN 2
      WHEN v_unit.unit_type = '3-Bedroom' THEN 3
      ELSE 0
    END;

    INSERT INTO public.listings (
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
      amenities,
      county,
      neighborhood,
      has_3d_tour,
      concierge_3d_requested,
      status
    )
    VALUES (
      p_manager_id,
      'rent',
      v_archetype,
      v_property.property_name || ' — ' || v_unit.unit_label,
      v_unit.unit_label,
      'Rental unit managed by ' || v_property.property_name || '.',
      v_unit.monthly_rent_kes,
      v_unit.deposit_kes,
      'As agreed with the landlord.',
      1,
      'Immediate',
      v_bedrooms,
      1,
      ARRAY[]::text[],
      v_county,
      v_neighborhood,
      false,
      false,
      'active'
    )
    RETURNING id INTO v_listing_id;

    INSERT INTO public.listing_contacts (
      listing_id,
      caretaker_name,
      caretaker_role,
      caretaker_phone,
      whatsapp_phone
    )
    VALUES (
      v_listing_id,
      COALESCE(NULLIF(btrim(v_property.caretaker_name), ''), v_profile.full_name, 'Property Manager'),
      'Caretaker',
      COALESCE(NULLIF(btrim(v_property.caretaker_phone), ''), v_profile.phone_number),
      COALESCE(NULLIF(btrim(v_property.caretaker_phone), ''), v_profile.phone_number)
    );

    UPDATE public.property_units
    SET listing_id = v_listing_id
    WHERE id = v_unit.id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'listing_id', v_listing_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_manager_subscription_checkout(
  p_manager_id uuid,
  p_tier text,
  p_phone_number text,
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
  v_transaction public.mpesa_transactions%ROWTYPE;
  v_key text;
  v_list integer;
  v_discount integer := 0;
  v_final integer;
  v_bonus integer := 0;
  v_max_properties integer;
  v_max_units integer;
  v_completed jsonb;
BEGIN
  IF p_tier NOT IN ('lite', 'portfolio', 'agency') THEN
    RETURN jsonb_build_object('outcome', 'invalid_tier');
  END IF;
  IF p_phone_number IS NULL OR p_phone_number !~ '^254[17][0-9]{8}$' THEN
    RETURN jsonb_build_object('outcome', 'invalid_phone');
  END IF;

  v_key := 'manager_' || p_tier || '_monthly';
  SELECT * INTO v_rule
  FROM public.platform_pricing_rules
  WHERE rule_key = v_key
    AND rule_type = 'fixed_kes'
    AND is_active
    AND (
      target_partner_id IS NULL
      OR target_partner_id = p_manager_id
    )
    AND effective_from <= now()
    AND (effective_until IS NULL OR effective_until > now())
  ORDER BY
    COALESCE(target_partner_id = p_manager_id, false) DESC,
    effective_from DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'pricing_unavailable');
  END IF;

  v_list := round(v_rule.value)::integer;
  IF v_list < 0 THEN
    RETURN jsonb_build_object('outcome', 'pricing_unavailable');
  END IF;
  v_max_properties := CASE p_tier
    WHEN 'lite' THEN 3
    WHEN 'portfolio' THEN 10
    ELSE NULL
  END;
  v_max_units := CASE p_tier
    WHEN 'lite' THEN 30
    WHEN 'portfolio' THEN 100
    ELSE 250
  END;

  PERFORM pg_advisory_xact_lock(
    hashtext('manager_subscription_checkout'),
    hashtext(p_manager_id::text)
  );

  IF (
    SELECT count(*)
    FROM public.mpesa_transactions
    WHERE user_id = p_manager_id
      AND created_at >= now() - interval '5 minutes'
  ) >= 3 THEN
    RETURN jsonb_build_object('outcome', 'rate_limited');
  END IF;

  IF p_promo_code IS NOT NULL AND btrim(p_promo_code) <> '' THEN
    SELECT * INTO v_promo
    FROM public.promo_codes
    WHERE code = upper(btrim(p_promo_code))
    FOR UPDATE;
    IF NOT FOUND
      OR NOT v_promo.is_active
      OR v_promo.starts_at > now()
      OR (v_promo.expires_at IS NOT NULL AND v_promo.expires_at <= now())
      OR (v_promo.max_total_uses IS NOT NULL AND v_promo.used_count >= v_promo.max_total_uses)
      OR (v_promo.target_user_id IS NOT NULL AND v_promo.target_user_id <> p_manager_id)
      OR v_promo.target_category IS NOT NULL
      OR v_promo.applies_to NOT IN ('manager_subscription', 'all')
      OR v_list < v_promo.min_amount_kes
      OR v_promo.discount_type = 'bonus_reveal_credits'
    THEN
      RETURN jsonb_build_object('outcome', 'invalid_promo');
    END IF;

    IF (
      SELECT count(*)
      FROM public.promo_redemptions
      WHERE promo_code_id = v_promo.id
        AND user_id = p_manager_id
    ) >= v_promo.max_uses_per_user THEN
      RETURN jsonb_build_object('outcome', 'invalid_promo');
    END IF;

    IF v_promo.first_time_only AND EXISTS (
      SELECT 1 FROM public.manager_subscriptions
      WHERE manager_id = p_manager_id
    ) THEN
      RETURN jsonb_build_object('outcome', 'invalid_promo');
    END IF;

    CASE v_promo.discount_type
      WHEN 'percent_off' THEN
        v_discount := round(v_list * v_promo.discount_value / 100)::integer;
      WHEN 'fixed_kes_off' THEN
        v_discount := LEAST(v_list, round(v_promo.discount_value)::integer);
      WHEN 'free_item' THEN
        v_discount := v_list;
    END CASE;
    v_discount := LEAST(v_list, GREATEST(0, v_discount));

    UPDATE public.promo_codes
    SET used_count = used_count + 1
    WHERE id = v_promo.id
      AND (max_total_uses IS NULL OR used_count < max_total_uses);
    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'invalid_promo');
    END IF;
  END IF;

  v_final := v_list - v_discount;

  INSERT INTO public.mpesa_transactions (
    user_id,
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
    checkout_type,
    subscription_tier
  )
  VALUES (
    p_manager_id,
    'rent',
    p_phone_number,
    v_final,
    'initiating',
    NULL,
    v_rule.id,
    v_list,
    v_discount,
    v_final,
    CASE WHEN v_promo.id IS NULL THEN NULL ELSE v_promo.id END,
    'manager_subscription',
    p_tier
  )
  RETURNING * INTO v_transaction;

  IF v_promo.id IS NOT NULL THEN
    INSERT INTO public.promo_redemptions (
      promo_code_id,
      user_id,
      transaction_id,
      discount_amount_kes
    )
    VALUES (v_promo.id, p_manager_id, v_transaction.id, v_discount);
  END IF;

  IF v_final = 0 THEN
    v_completed := public.complete_manager_subscription_transaction(
      v_transaction.id,
      NULL,
      NULL,
      NULL,
      0,
      0,
      'Activated with a zero-cost promotion.'
    );
    IF COALESCE((v_completed->>'ok')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'Zero-cost manager subscription activation failed.';
    END IF;
    RETURN jsonb_build_object(
      'outcome', 'free',
      'transaction_id', v_transaction.id,
      'final_amount_kes', 0,
      'tier', p_tier
    );
  END IF;

  RETURN jsonb_build_object(
    'outcome', 'created',
    'transaction_id', v_transaction.id,
    'final_amount_kes', v_final,
    'tier', p_tier
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_manager_subscription_transaction(
  p_transaction_id uuid,
  p_checkout_request_id text,
  p_merchant_request_id text,
  p_receipt text,
  p_amount_kes numeric,
  p_result_code integer,
  p_result_desc text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_transaction public.mpesa_transactions%ROWTYPE;
  v_subscription public.manager_subscriptions%ROWTYPE;
  v_tier text;
  v_max_properties integer;
  v_max_units integer;
  v_expires_at timestamptz;
BEGIN
  IF p_result_code IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'outcome', 'invalid_result');
  END IF;

  SELECT * INTO v_transaction
  FROM public.mpesa_transactions
  WHERE id = p_transaction_id
  FOR UPDATE;
  IF NOT FOUND OR v_transaction.checkout_type <> 'manager_subscription' THEN
    RETURN jsonb_build_object('ok', true, 'outcome', 'ignored');
  END IF;
  IF v_transaction.status NOT IN ('pending', 'initiating') THEN
    RETURN jsonb_build_object('ok', true, 'outcome', 'ignored');
  END IF;
  IF p_checkout_request_id IS NOT NULL
    AND v_transaction.checkout_request_id IS NOT NULL
    AND v_transaction.checkout_request_id IS DISTINCT FROM p_checkout_request_id
  THEN
    RETURN jsonb_build_object('ok', true, 'outcome', 'rejected', 'reason', 'checkout_request_id_mismatch');
  END IF;
  IF v_transaction.merchant_request_id IS NOT NULL
    AND v_transaction.merchant_request_id IS DISTINCT FROM p_merchant_request_id
  THEN
    RETURN jsonb_build_object('ok', true, 'outcome', 'rejected', 'reason', 'merchant_request_id_mismatch');
  END IF;

  IF p_result_code = 0 THEN
    IF p_amount_kes IS NULL
      OR p_amount_kes < COALESCE(v_transaction.final_amount_kes, v_transaction.amount_kes)
    THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'rejected', 'reason', 'amount_mismatch');
    END IF;

    v_tier := v_transaction.subscription_tier;
    v_max_properties := CASE v_tier
      WHEN 'lite' THEN 3
      WHEN 'portfolio' THEN 10
      WHEN 'agency' THEN NULL
      ELSE NULL
    END;
    v_max_units := CASE v_tier
      WHEN 'lite' THEN 30
      WHEN 'portfolio' THEN 100
      WHEN 'agency' THEN 250
      ELSE NULL
    END;
    IF v_max_units IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'outcome', 'invalid_tier');
    END IF;

    UPDATE public.mpesa_transactions
    SET status = 'completed',
        mpesa_receipt_number = p_receipt,
        result_code = p_result_code,
        result_desc = p_result_desc,
        completed_at = now()
    WHERE id = v_transaction.id;

    PERFORM pg_advisory_xact_lock(
      hashtext('manager_subscription_activate'),
      hashtext(v_transaction.user_id::text)
    );

    UPDATE public.manager_subscriptions
    SET status = 'expired'
    WHERE manager_id = v_transaction.user_id
      AND status IN ('active', 'grace')
      AND grace_ends_at <= now();

    SELECT * INTO v_subscription
    FROM public.manager_subscriptions
    WHERE manager_id = v_transaction.user_id
      AND status IN ('active', 'grace')
    ORDER BY expires_at DESC
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
      v_expires_at := GREATEST(v_subscription.expires_at, now()) + interval '30 days';
      UPDATE public.manager_subscriptions
      SET tier = v_tier,
          status = 'active',
          max_properties = v_max_properties,
          max_units = v_max_units,
          expires_at = v_expires_at,
          grace_ends_at = v_expires_at + interval '14 days',
          mpesa_transaction_id = v_transaction.id,
          payment_ref = p_receipt
      WHERE id = v_subscription.id;
    ELSE
      v_expires_at := now() + interval '30 days';
      INSERT INTO public.manager_subscriptions (
        manager_id,
        tier,
        status,
        max_properties,
        max_units,
        started_at,
        expires_at,
        grace_ends_at,
        mpesa_transaction_id,
        payment_ref
      )
      VALUES (
        v_transaction.user_id,
        v_tier,
        'active',
        v_max_properties,
        v_max_units,
        now(),
        v_expires_at,
        v_expires_at + interval '14 days',
        v_transaction.id,
        p_receipt
      );
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'outcome', 'completed',
      'transaction_id', v_transaction.id,
      'tier', v_tier,
      'expires_at', v_expires_at
    );
  END IF;

  UPDATE public.mpesa_transactions
  SET status = CASE WHEN p_result_code = 1032 THEN 'cancelled' ELSE 'failed' END,
      result_code = p_result_code,
      result_desc = p_result_desc
  WHERE id = v_transaction.id;

  PERFORM public.release_category_pass_promo(v_transaction.id);

  RETURN jsonb_build_object(
    'ok', true,
    'outcome', CASE WHEN p_result_code = 1032 THEN 'cancelled' ELSE 'failed' END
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
    'manager_subscription_gross_kes',
    COALESCE((
      SELECT sum(COALESCE(final_amount_kes, amount_kes))
      FROM public.mpesa_transactions
      WHERE status = 'completed'
        AND checkout_type = 'manager_subscription'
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
    (SELECT count(*) FROM public.category_passes WHERE expires_at > now()),
    'active_manager_subscriptions',
    (
      SELECT count(*)
      FROM public.manager_subscriptions
      WHERE status = 'active' AND expires_at > now()
    )
  );
$function$;

REVOKE ALL ON FUNCTION public.record_caretaker_pin_failure(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_caretaker_pin_failure(uuid)
  TO service_role;
REVOKE ALL ON FUNCTION public.manager_publish_unit(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.manager_publish_unit(uuid, uuid)
  TO service_role;
REVOKE ALL ON FUNCTION public.create_manager_subscription_checkout(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_manager_subscription_checkout(uuid, text, text, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.complete_manager_subscription_transaction(uuid, text, text, text, numeric, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_manager_subscription_transaction(uuid, text, text, text, numeric, integer, text)
  TO service_role;
