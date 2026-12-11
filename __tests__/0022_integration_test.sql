-- ============================================================
-- PHASE 13C.5 PREDEPLOYMENT INTEGRATION TEST FOR MIGRATION 0022
-- Run in Supabase SQL Editor. Ends cleanly in ROLLBACK.
-- Uses temporary fixtures with explicit SKUs (never invokes SKU generator).
-- ============================================================

BEGIN;

-- ============================================================
-- 1. APPLY MIGRATION 0022 DDL INSIDE TRANSACTION
-- ============================================================

DO $$
BEGIN
    IF to_regprocedure('public.is_admin(uuid)') IS NULL THEN
        RAISE EXCEPTION 'Pre-flight check failed: Required function public.is_admin(uuid) is missing.';
    END IF;

    IF to_regclass('public.orders') IS NULL OR to_regclass('public.product_variants') IS NULL THEN
        RAISE EXCEPTION 'Pre-flight check failed: Required tables public.orders or public.product_variants are missing.';
    END IF;

    IF to_regclass('public.shipping_settings') IS NOT NULL THEN
        RAISE EXCEPTION 'Pre-flight check failed: Table public.shipping_settings already exists.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'shipping_snapshot'
    ) THEN
        RAISE EXCEPTION 'Pre-flight check failed: Column public.orders.shipping_snapshot already exists.';
    END IF;
END
$$;

CREATE TABLE public.shipping_settings (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    shipping_mode TEXT NOT NULL DEFAULT 'fixed'
        CHECK (shipping_mode IN ('fixed', 'weight_based')),
    fixed_charge NUMERIC(10,2) NOT NULL DEFAULT 100.00
        CHECK (
            fixed_charge::TEXT NOT IN ('NaN', 'Infinity', '-Infinity')
            AND fixed_charge >= 0
            AND fixed_charge <= 99999999.99
            AND fixed_charge = pg_catalog.round(fixed_charge, 2)
        ),
    weight_slab_g NUMERIC(12,3)
        CHECK (
            weight_slab_g IS NULL OR (
                weight_slab_g::TEXT NOT IN ('NaN', 'Infinity', '-Infinity')
                AND weight_slab_g > 0
                AND weight_slab_g <= 10000000
                AND weight_slab_g = pg_catalog.round(weight_slab_g, 3)
            )
        ),
    first_slab_charge NUMERIC(10,2)
        CHECK (
            first_slab_charge IS NULL OR (
                first_slab_charge::TEXT NOT IN ('NaN', 'Infinity', '-Infinity')
                AND first_slab_charge >= 0
                AND first_slab_charge <= 99999999.99
                AND first_slab_charge = pg_catalog.round(first_slab_charge, 2)
            )
        ),
    additional_slab_charge NUMERIC(10,2)
        CHECK (
            additional_slab_charge IS NULL OR (
                additional_slab_charge::TEXT NOT IN ('NaN', 'Infinity', '-Infinity')
                AND additional_slab_charge >= 0
                AND additional_slab_charge <= 99999999.99
                AND additional_slab_charge = pg_catalog.round(additional_slab_charge, 2)
            )
        ),
    config_version INTEGER NOT NULL DEFAULT 1 CHECK (config_version >= 1),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    CONSTRAINT shipping_settings_weight_mode_valid_check CHECK (
        shipping_mode = 'fixed' OR (
            weight_slab_g IS NOT NULL
            AND weight_slab_g > 0
            AND first_slab_charge IS NOT NULL
            AND first_slab_charge >= 0
            AND additional_slab_charge IS NOT NULL
            AND additional_slab_charge >= 0
        )
    )
);

INSERT INTO public.shipping_settings (
    id, shipping_mode, fixed_charge, weight_slab_g, first_slab_charge, additional_slab_charge, config_version
) VALUES (
    1, 'fixed', 100.00, NULL, NULL, NULL, 1
);

ALTER TABLE public.shipping_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can view shipping settings"
ON public.shipping_settings
FOR SELECT
TO authenticated
USING (public.is_admin(auth.uid()));

REVOKE ALL PRIVILEGES ON TABLE public.shipping_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.shipping_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.shipping_settings TO service_role;

ALTER TABLE public.orders
    ADD COLUMN shipping_snapshot JSONB;

REVOKE INSERT (shipping_snapshot), UPDATE (shipping_snapshot), REFERENCES (shipping_snapshot)
    ON TABLE public.orders FROM PUBLIC, anon, authenticated;
REVOKE SELECT (shipping_snapshot)
    ON TABLE public.orders FROM PUBLIC, anon;

CREATE OR REPLACE FUNCTION public.get_admin_shipping_settings()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_settings public.shipping_settings%ROWTYPE;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can view shipping settings.';
    END IF;

    SELECT * INTO STRICT v_settings
    FROM public.shipping_settings
    WHERE id = 1;

    RETURN pg_catalog.jsonb_build_object(
        'shipping_mode', v_settings.shipping_mode,
        'fixed_charge', v_settings.fixed_charge,
        'weight_slab_g', v_settings.weight_slab_g,
        'first_slab_charge', v_settings.first_slab_charge,
        'additional_slab_charge', v_settings.additional_slab_charge,
        'config_version', v_settings.config_version,
        'updated_at', v_settings.updated_at,
        'updated_by', v_settings.updated_by
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_shipping_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_shipping_settings() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.update_shipping_settings(
    p_expected_version INTEGER,
    p_shipping_mode TEXT,
    p_fixed_charge NUMERIC,
    p_weight_slab_g NUMERIC,
    p_first_slab_charge NUMERIC,
    p_additional_slab_charge NUMERIC
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_settings public.shipping_settings%ROWTYPE;
    v_updated public.shipping_settings%ROWTYPE;
    v_now TIMESTAMPTZ;
    v_max_amount CONSTANT NUMERIC := 99999999.99;
    v_max_slab CONSTANT NUMERIC := 10000000;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can update shipping settings.';
    END IF;

    IF p_expected_version IS NULL OR p_expected_version < 1 THEN
        RAISE EXCEPTION 'Valid expected configuration version is required.';
    END IF;

    IF p_shipping_mode IS NULL OR p_shipping_mode NOT IN ('fixed', 'weight_based') THEN
        RAISE EXCEPTION 'Shipping mode must be either fixed or weight_based.';
    END IF;

    IF p_fixed_charge IS NULL
       OR p_fixed_charge::TEXT IN ('NaN', 'Infinity', '-Infinity')
       OR p_fixed_charge < 0
       OR p_fixed_charge > v_max_amount
       OR p_fixed_charge <> pg_catalog.round(p_fixed_charge, 2) THEN
        RAISE EXCEPTION 'Fixed shipping charge must be a finite non-negative amount with at most 2 decimal places.';
    END IF;

    IF p_weight_slab_g IS NOT NULL AND (
        p_weight_slab_g::TEXT IN ('NaN', 'Infinity', '-Infinity')
        OR p_weight_slab_g <= 0
        OR p_weight_slab_g > v_max_slab
        OR p_weight_slab_g <> pg_catalog.round(p_weight_slab_g, 3)
    ) THEN
        RAISE EXCEPTION 'Weight slab must be a positive finite number of grams (up to 10,000,000 g and at most 3 decimal places).';
    END IF;

    IF p_first_slab_charge IS NOT NULL AND (
        p_first_slab_charge::TEXT IN ('NaN', 'Infinity', '-Infinity')
        OR p_first_slab_charge < 0
        OR p_first_slab_charge > v_max_amount
        OR p_first_slab_charge <> pg_catalog.round(p_first_slab_charge, 2)
    ) THEN
        RAISE EXCEPTION 'First slab charge must be a finite non-negative amount with at most 2 decimal places.';
    END IF;

    IF p_additional_slab_charge IS NOT NULL AND (
        p_additional_slab_charge::TEXT IN ('NaN', 'Infinity', '-Infinity')
        OR p_additional_slab_charge < 0
        OR p_additional_slab_charge > v_max_amount
        OR p_additional_slab_charge <> pg_catalog.round(p_additional_slab_charge, 2)
    ) THEN
        RAISE EXCEPTION 'Additional slab charge must be a finite non-negative amount with at most 2 decimal places.';
    END IF;

    IF p_shipping_mode = 'weight_based' AND (
        p_weight_slab_g IS NULL
        OR p_first_slab_charge IS NULL
        OR p_additional_slab_charge IS NULL
    ) THEN
        RAISE EXCEPTION 'Weight slab, first slab charge, and additional slab charge are required before activating weight-based shipping.';
    END IF;

    SELECT * INTO STRICT v_settings
    FROM public.shipping_settings
    WHERE id = 1
    FOR UPDATE;

    IF v_settings.config_version IS DISTINCT FROM p_expected_version THEN
        RAISE EXCEPTION 'Shipping settings were updated by another administrator (expected version %, current version %). Please reload before saving.',
            p_expected_version, v_settings.config_version;
    END IF;

    v_now := pg_catalog.clock_timestamp();

    UPDATE public.shipping_settings
    SET shipping_mode = p_shipping_mode,
        fixed_charge = p_fixed_charge,
        weight_slab_g = p_weight_slab_g,
        first_slab_charge = p_first_slab_charge,
        additional_slab_charge = p_additional_slab_charge,
        config_version = v_settings.config_version + 1,
        updated_at = v_now,
        updated_by = v_user_id
    WHERE id = 1
    RETURNING * INTO STRICT v_updated;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'shipping_mode', v_updated.shipping_mode,
        'fixed_charge', v_updated.fixed_charge,
        'weight_slab_g', v_updated.weight_slab_g,
        'first_slab_charge', v_updated.first_slab_charge,
        'additional_slab_charge', v_updated.additional_slab_charge,
        'config_version', v_updated.config_version,
        'updated_at', v_updated.updated_at,
        'updated_by', v_updated.updated_by
    );
END;
$$;

REVOKE ALL ON FUNCTION public.update_shipping_settings(INTEGER, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shipping_settings(INTEGER, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.compute_shipping_quote(
    p_items JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_settings public.shipping_settings%ROWTYPE;
    v_item JSONB;
    v_items JSONB;
    v_product_id UUID;
    v_variant_id UUID;
    v_quantity NUMERIC;
    v_line RECORD;
    v_product public.products%ROWTYPE;
    v_variant public.product_variants%ROWTYPE;
    v_tier_price NUMERIC;
    v_effective_price NUMERIC;
    v_line_total NUMERIC;
    v_subtotal NUMERIC := 0;
    v_line_weight_g NUMERIC;
    v_total_weight_g NUMERIC := 0;
    v_weight_complete BOOLEAN := true;
    v_missing_weight_items JSONB := '[]'::jsonb;
    v_unavailable_items JSONB := '[]'::jsonb;
    v_quote_items JSONB := '[]'::jsonb;
    v_slab_count_num NUMERIC;
    v_slab_count INTEGER := NULL;
    v_shipping_charge NUMERIC := NULL;
    v_total_amount NUMERIC := NULL;
    v_quote_available BOOLEAN := false;
    v_error_message TEXT := NULL;
    v_quote_hash TEXT := NULL;
    v_hash_payload JSONB;
    v_max_amount CONSTANT NUMERIC := 99999999.99;
    v_max_quantity CONSTANT INTEGER := 100000;
    v_uuid_regex CONSTANT TEXT := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
BEGIN
    SELECT * INTO STRICT v_settings
    FROM public.shipping_settings
    WHERE id = 1;

    IF p_items IS NULL THEN
        RAISE EXCEPTION 'Cart items payload is required.';
    END IF;

    IF pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Cart must be a JSON array.';
    END IF;

    IF pg_catalog.octet_length(p_items::TEXT) > 65536 OR pg_catalog.jsonb_array_length(p_items) > 100 THEN
        RAISE EXCEPTION 'Cart must contain at most 100 items and be at most 64 KiB.';
    END IF;

    IF pg_catalog.jsonb_array_length(p_items) = 0 THEN
        RETURN pg_catalog.jsonb_build_object(
            'quote_available', false,
            'is_empty', true,
            'shipping_mode', v_settings.shipping_mode,
            'config_version', v_settings.config_version,
            'fixed_charge', v_settings.fixed_charge,
            'weight_slab_g', v_settings.weight_slab_g,
            'first_slab_charge', v_settings.first_slab_charge,
            'additional_slab_charge', v_settings.additional_slab_charge,
            'slab_count', NULL,
            'total_weight_g', 0,
            'weight_complete', true,
            'subtotal_amount', NULL,
            'shipping_charge', NULL,
            'total_amount', NULL,
            'quote_hash', NULL,
            'missing_weight_items', '[]'::jsonb,
            'unavailable_items', '[]'::jsonb,
            'items', '[]'::jsonb,
            'error_message', 'Your cart is empty.'
        );
    END IF;

    FOR v_item IN SELECT j.value FROM pg_catalog.jsonb_array_elements(p_items) AS j(value) LOOP
        IF pg_catalog.jsonb_typeof(v_item) IS DISTINCT FROM 'object'
           OR pg_catalog.jsonb_typeof(v_item->'product_id') IS DISTINCT FROM 'string'
           OR pg_catalog.jsonb_typeof(v_item->'variant_id') IS DISTINCT FROM 'string'
           OR pg_catalog.jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'Each item requires product_id, variant_id and numeric quantity.';
        END IF;

        IF (v_item->>'product_id') !~ v_uuid_regex OR (v_item->>'variant_id') !~ v_uuid_regex THEN
            RAISE EXCEPTION 'Each item requires valid UUID product_id and variant_id.';
        END IF;

        v_quantity := (v_item->>'quantity')::NUMERIC;
        IF v_quantity::TEXT IN ('NaN', 'Infinity', '-Infinity')
           OR v_quantity < 1
           OR v_quantity > v_max_quantity
           OR v_quantity <> pg_catalog.trunc(v_quantity) THEN
            RAISE EXCEPTION 'Each quantity must be a positive integer no greater than %.', v_max_quantity;
        END IF;
    END LOOP;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.jsonb_array_elements(p_items) AS j(value)
        GROUP BY (j.value->>'variant_id')::UUID
        HAVING COUNT(DISTINCT (j.value->>'product_id')::UUID) > 1
    ) THEN
        RAISE EXCEPTION 'Conflicting product IDs for the same variant.';
    END IF;

    SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
            'product_id', q.product_id,
            'variant_id', q.variant_id,
            'quantity', q.quantity
        )
        ORDER BY q.product_id, q.variant_id
    )
    INTO v_items
    FROM (
        SELECT
            (j.value->>'product_id')::UUID AS product_id,
            (j.value->>'variant_id')::UUID AS variant_id,
            SUM((j.value->>'quantity')::NUMERIC)::INTEGER AS quantity
        FROM pg_catalog.jsonb_array_elements(p_items) AS j(value)
        GROUP BY 1, 2
    ) q;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.jsonb_array_elements(v_items) AS j(value)
        WHERE (j.value->>'quantity')::NUMERIC > v_max_quantity
    ) THEN
        RAISE EXCEPTION 'Aggregated quantity exceeds the per-variant limit.';
    END IF;

    FOR v_line IN
        SELECT
            (j.value->>'product_id')::UUID AS product_id,
            (j.value->>'variant_id')::UUID AS variant_id,
            ((j.value->>'quantity')::NUMERIC)::INTEGER AS quantity
        FROM pg_catalog.jsonb_array_elements(v_items) AS j(value)
        ORDER BY 1, 2
    LOOP
        SELECT p.* INTO v_product
        FROM public.products p
        WHERE p.id = v_line.product_id;

        SELECT v.* INTO v_variant
        FROM public.product_variants v
        WHERE v.id = v_line.variant_id
          AND v.product_id = v_line.product_id;

        IF v_product.id IS NULL
           OR v_variant.id IS NULL
           OR v_product.is_active IS NOT TRUE
           OR v_product.archived_at IS NOT NULL
           OR v_variant.is_active IS NOT TRUE THEN
            v_unavailable_items := v_unavailable_items || pg_catalog.jsonb_build_object(
                'product_id', v_line.product_id,
                'variant_id', v_line.variant_id,
                'message', 'Unavailable Product'
            );
            CONTINUE;
        END IF;

        SELECT unit_price INTO v_tier_price
        FROM public.product_variant_price_tiers
        WHERE variant_id = v_variant.id
          AND min_quantity <= v_line.quantity
        ORDER BY min_quantity DESC
        LIMIT 1;

        v_effective_price := COALESCE(v_tier_price, v_variant.price);

        IF v_effective_price IS NULL
           OR v_effective_price::TEXT IN ('NaN', 'Infinity', '-Infinity')
           OR v_effective_price < 0
           OR v_effective_price > v_max_amount
           OR v_effective_price <> pg_catalog.round(v_effective_price, 2) THEN
            RAISE EXCEPTION 'Invalid INR price for SKU %.', v_variant.sku;
        END IF;

        v_line_total := pg_catalog.round(v_effective_price * v_line.quantity, 2);
        v_subtotal := v_subtotal + v_line_total;

        IF v_variant.weight_g IS NULL
           OR v_variant.weight_g::TEXT IN ('NaN', 'Infinity', '-Infinity')
           OR v_variant.weight_g <= 0 THEN
            v_weight_complete := false;
            v_line_weight_g := NULL;
            v_missing_weight_items := v_missing_weight_items || pg_catalog.jsonb_build_object(
                'product_id', v_product.id,
                'variant_id', v_variant.id,
                'product_name', v_product.name,
                'sku', v_variant.sku
            );
        ELSE
            v_line_weight_g := v_variant.weight_g * v_line.quantity;
            v_total_weight_g := v_total_weight_g + v_line_weight_g;
        END IF;

        v_quote_items := v_quote_items || pg_catalog.jsonb_build_object(
            'product_id', v_product.id,
            'variant_id', v_variant.id,
            'sku', v_variant.sku,
            'quantity', v_line.quantity,
            'effective_unit_price', v_effective_price,
            'line_total', v_line_total,
            'weight_g', v_variant.weight_g,
            'line_weight_g', v_line_weight_g
        );
    END LOOP;

    IF pg_catalog.jsonb_array_length(v_unavailable_items) > 0 THEN
        v_quote_available := false;
        v_error_message := 'One or more items in your cart are no longer available.';
    ELSIF v_settings.shipping_mode = 'fixed' THEN
        v_shipping_charge := v_settings.fixed_charge;
        v_slab_count := NULL;
        v_quote_available := true;
    ELSE
        IF v_settings.weight_slab_g IS NULL
           OR v_settings.weight_slab_g <= 0
           OR v_settings.first_slab_charge IS NULL
           OR v_settings.additional_slab_charge IS NULL THEN
            v_quote_available := false;
            v_error_message := 'Shipping calculation unavailable: weight-based rates are not configured.';
        ELSIF v_weight_complete IS NOT TRUE OR v_total_weight_g <= 0 THEN
            v_quote_available := false;
            v_error_message := 'Shipping calculation unavailable because one or more products are missing valid weight information.';
        ELSE
            v_slab_count_num := pg_catalog.ceil(v_total_weight_g / v_settings.weight_slab_g);
            v_shipping_charge := pg_catalog.round(
                v_settings.first_slab_charge
                + GREATEST(0::NUMERIC, v_slab_count_num - 1) * v_settings.additional_slab_charge,
                2
            );
            IF v_slab_count_num > 2147483647 OR v_shipping_charge > v_max_amount THEN
                v_quote_available := false;
                v_shipping_charge := NULL;
                v_error_message := 'Calculated shipping charge exceeds supported monetary range.';
            ELSE
                v_slab_count := v_slab_count_num::INTEGER;
                v_quote_available := true;
            END IF;
        END IF;
    END IF;

    IF v_quote_available THEN
        v_total_amount := pg_catalog.round(v_subtotal + v_shipping_charge, 2);
        IF v_total_amount > v_max_amount THEN
            v_quote_available := false;
            v_shipping_charge := NULL;
            v_total_amount := NULL;
            v_error_message := 'Order total exceeds supported monetary range.';
        END IF;
    END IF;

    IF v_quote_available THEN
        v_hash_payload := pg_catalog.jsonb_build_object(
            'shipping_mode', v_settings.shipping_mode,
            'config_version', v_settings.config_version,
            'total_weight_g', CASE WHEN v_weight_complete THEN v_total_weight_g ELSE NULL END,
            'weight_complete', v_weight_complete,
            'weight_slab_g', v_settings.weight_slab_g,
            'slab_count', v_slab_count,
            'fixed_charge', v_settings.fixed_charge,
            'first_slab_charge', v_settings.first_slab_charge,
            'additional_slab_charge', v_settings.additional_slab_charge,
            'subtotal_amount', v_subtotal,
            'shipping_charge', v_shipping_charge,
            'total_amount', v_total_amount,
            'items', v_quote_items
        );
        v_quote_hash := pg_catalog.encode(
            pg_catalog.sha256(pg_catalog.convert_to(v_hash_payload::TEXT, 'UTF8')),
            'hex'
        );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'quote_available', v_quote_available,
        'is_empty', false,
        'shipping_mode', v_settings.shipping_mode,
        'config_version', v_settings.config_version,
        'fixed_charge', v_settings.fixed_charge,
        'weight_slab_g', v_settings.weight_slab_g,
        'first_slab_charge', v_settings.first_slab_charge,
        'additional_slab_charge', v_settings.additional_slab_charge,
        'slab_count', v_slab_count,
        'total_weight_g', CASE WHEN v_weight_complete THEN v_total_weight_g ELSE NULL END,
        'weight_complete', v_weight_complete,
        'subtotal_amount', v_subtotal,
        'shipping_charge', v_shipping_charge,
        'total_amount', v_total_amount,
        'quote_hash', v_quote_hash,
        'missing_weight_items', v_missing_weight_items,
        'unavailable_items', v_unavailable_items,
        'items', v_quote_items,
        'error_message', v_error_message
    );
END;
$$;

REVOKE ALL ON FUNCTION public.compute_shipping_quote(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_shipping_quote(JSONB) TO service_role;

CREATE OR REPLACE FUNCTION public.get_shipping_quote(
    p_items JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    RETURN public.compute_shipping_quote(p_items);
END;
$$;

REVOKE ALL ON FUNCTION public.get_shipping_quote(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_shipping_quote(JSONB) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.initiate_checkout_v2(
    p_customer_id UUID,
    p_idempotency_key UUID,
    p_shipping_address_id UUID,
    p_billing_address_id UUID,
    p_items JSONB,
    p_expected_quote JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_order public.orders%ROWTYPE;
    v_item JSONB;
    v_items JSONB;
    v_request JSONB;
    v_product_id UUID;
    v_variant_id UUID;
    v_quantity NUMERIC;
    v_address_id UUID;
    v_address public.addresses%ROWTYPE;
    v_shipping JSONB;
    v_billing JSONB;
    v_product public.products%ROWTYPE;
    v_variant public.product_variants%ROWTYPE;
    v_line RECORD;
    v_reserved BIGINT;
    v_quote JSONB;
    v_subtotal NUMERIC := 0;
    v_shipping_charge NUMERIC := 0;
    v_total NUMERIC;
    v_shipping_snapshot JSONB;
    v_now TIMESTAMPTZ;
    v_expiry TIMESTAMPTZ;
    v_max_amount CONSTANT NUMERIC := 99999999.99;
    v_max_quantity CONSTANT INTEGER := 100000;
    v_lines_data JSONB := '[]'::jsonb;
    v_expected_config_version INTEGER;
    v_expected_shipping NUMERIC;
    v_expected_subtotal NUMERIC;
    v_expected_total NUMERIC;
    v_expected_hash TEXT;
BEGIN
    IF p_customer_id IS NULL OR p_idempotency_key IS NULL THEN
        RAISE EXCEPTION 'Customer identity and idempotency key are required.';
    END IF;
    IF p_shipping_address_id IS NULL OR p_billing_address_id IS NULL THEN
        RAISE EXCEPTION 'Shipping and billing addresses are required.';
    END IF;
    IF pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Cart must be a JSON array.';
    END IF;
    IF pg_catalog.jsonb_array_length(p_items) NOT BETWEEN 1 AND 100
       OR pg_catalog.octet_length(p_items::TEXT) > 65536 THEN
        RAISE EXCEPTION 'Cart must contain 1 to 100 items and be at most 64 KiB.';
    END IF;

    FOR v_item IN SELECT j.value FROM pg_catalog.jsonb_array_elements(p_items) AS j(value) LOOP
        IF pg_catalog.jsonb_typeof(v_item) IS DISTINCT FROM 'object'
           OR pg_catalog.jsonb_typeof(v_item->'product_id') IS DISTINCT FROM 'string'
           OR pg_catalog.jsonb_typeof(v_item->'variant_id') IS DISTINCT FROM 'string'
           OR pg_catalog.jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'Each item requires product_id, variant_id and numeric quantity.';
        END IF;
        v_product_id := (v_item->>'product_id')::UUID;
        v_variant_id := (v_item->>'variant_id')::UUID;
        v_quantity := (v_item->>'quantity')::NUMERIC;
        IF v_quantity < 1 OR v_quantity > v_max_quantity OR v_quantity <> pg_catalog.trunc(v_quantity) THEN
            RAISE EXCEPTION 'Each quantity must be a positive integer no greater than %.', v_max_quantity;
        END IF;
    END LOOP;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.jsonb_array_elements(p_items) AS j(value)
        GROUP BY (j.value->>'variant_id')::UUID
        HAVING COUNT(DISTINCT (j.value->>'product_id')::UUID) > 1
    ) THEN
        RAISE EXCEPTION 'Conflicting product IDs for the same variant.';
    END IF;

    SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
            'product_id', q.product_id,
            'variant_id', q.variant_id,
            'quantity', q.quantity
        )
        ORDER BY q.product_id, q.variant_id
    )
    INTO v_items
    FROM (
        SELECT
            (j.value->>'product_id')::UUID AS product_id,
            (j.value->>'variant_id')::UUID AS variant_id,
            SUM((j.value->>'quantity')::NUMERIC) AS quantity
        FROM pg_catalog.jsonb_array_elements(p_items) AS j(value)
        GROUP BY 1, 2
    ) q;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.jsonb_array_elements(v_items) AS j(value)
        WHERE (j.value->>'quantity')::NUMERIC > v_max_quantity
    ) THEN
        RAISE EXCEPTION 'Aggregated quantity exceeds the per-variant limit.';
    END IF;

    v_request := pg_catalog.jsonb_build_object(
        'shipping_address_id', p_shipping_address_id,
        'billing_address_id', p_billing_address_id,
        'items', v_items
    );

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('alex_checkout:' || p_customer_id::TEXT || ':' || p_idempotency_key::TEXT, 0)
    );

    SELECT o.* INTO v_order
    FROM public.orders o
    WHERE o.profile_id = p_customer_id
      AND o.idempotency_key = p_idempotency_key
    FOR UPDATE;

    IF FOUND THEN
        IF v_order.checkout_fingerprint IS DISTINCT FROM v_request THEN
            RAISE EXCEPTION 'Idempotency key reused with conflicting checkout details.';
        END IF;

        RETURN pg_catalog.jsonb_build_object(
            'success', true,
            'replayed', true,
            'order_id', v_order.id,
            'status', CASE
                WHEN v_order.status = 'pending' AND v_order.checkout_expires_at <= pg_catalog.clock_timestamp() THEN 'expired'
                ELSE v_order.status
            END,
            'subtotal_amount', v_order.subtotal_amount,
            'shipping_charge', v_order.shipping_charge,
            'total_amount', v_order.total_amount,
            'shipping_snapshot', v_order.shipping_snapshot,
            'expires_at', v_order.checkout_expires_at
        );
    END IF;

    IF p_expected_quote IS NULL
       OR pg_catalog.jsonb_typeof(p_expected_quote) IS DISTINCT FROM 'object'
       OR pg_catalog.jsonb_typeof(p_expected_quote->'config_version') IS DISTINCT FROM 'number'
       OR pg_catalog.jsonb_typeof(p_expected_quote->'shipping_charge') IS DISTINCT FROM 'number'
       OR pg_catalog.jsonb_typeof(p_expected_quote->'subtotal_amount') IS DISTINCT FROM 'number'
       OR pg_catalog.jsonb_typeof(p_expected_quote->'total_amount') IS DISTINCT FROM 'number'
       OR pg_catalog.jsonb_typeof(p_expected_quote->'quote_hash') IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'Confirmed shipping quote is required before placing order.';
    END IF;

    v_expected_config_version := ((p_expected_quote->>'config_version')::NUMERIC)::INTEGER;
    v_expected_shipping := (p_expected_quote->>'shipping_charge')::NUMERIC;
    v_expected_subtotal := (p_expected_quote->>'subtotal_amount')::NUMERIC;
    v_expected_total := (p_expected_quote->>'total_amount')::NUMERIC;
    v_expected_hash := p_expected_quote->>'quote_hash';

    PERFORM 1 FROM public.profiles p WHERE p.id = p_customer_id FOR KEY SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Customer profile not found.';
    END IF;

    FOR v_address_id IN
        SELECT DISTINCT x.id
        FROM (VALUES (p_shipping_address_id), (p_billing_address_id)) x(id)
        ORDER BY x.id
    LOOP
        SELECT a.* INTO v_address
        FROM public.addresses a
        WHERE a.id = v_address_id AND a.profile_id = p_customer_id
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Address not found or unauthorized.';
        END IF;

        IF COALESCE(pg_catalog.btrim(v_address.first_name), '') = ''
           OR COALESCE(pg_catalog.btrim(v_address.line1), '') = ''
           OR COALESCE(pg_catalog.btrim(v_address.city), '') = ''
           OR COALESCE(pg_catalog.btrim(v_address.postal_code), '') = ''
           OR COALESCE(pg_catalog.btrim(v_address.country), '') = '' THEN
            RAISE EXCEPTION 'Address requires recipient first name, line1, city, postal code and country.';
        END IF;

        IF v_address_id = p_shipping_address_id THEN
            v_shipping := pg_catalog.to_jsonb(v_address) - 'profile_id' - 'created_at' - 'updated_at';
        END IF;
        IF v_address_id = p_billing_address_id THEN
            v_billing := pg_catalog.to_jsonb(v_address) - 'profile_id' - 'created_at' - 'updated_at';
        END IF;
    END LOOP;

    FOR v_product_id IN
        SELECT DISTINCT (j.value->>'product_id')::UUID
        FROM pg_catalog.jsonb_array_elements(v_items) AS j(value)
        ORDER BY 1
    LOOP
        SELECT p.* INTO v_product FROM public.products p WHERE p.id = v_product_id FOR UPDATE;
        IF NOT FOUND OR v_product.is_active IS NOT TRUE OR v_product.archived_at IS NOT NULL THEN
            RAISE EXCEPTION 'Product % is unavailable.', v_product_id;
        END IF;
    END LOOP;

    FOR v_line IN
        SELECT
            (j.value->>'variant_id')::UUID AS variant_id,
            (j.value->>'product_id')::UUID AS product_id
        FROM pg_catalog.jsonb_array_elements(v_items) AS j(value)
        ORDER BY 1
    LOOP
        SELECT v.* INTO v_variant
        FROM public.product_variants v
        WHERE v.id = v_line.variant_id AND v.product_id = v_line.product_id
        FOR UPDATE;

        IF NOT FOUND OR v_variant.is_active IS NOT TRUE THEN
            RAISE EXCEPTION 'Variant % is unavailable or does not belong to the product.', v_line.variant_id;
        END IF;
    END LOOP;

    PERFORM 1 FROM public.shipping_settings WHERE id = 1 FOR SHARE;

    v_now := pg_catalog.clock_timestamp();

    FOR v_line IN
        SELECT
            (j.value->>'variant_id')::UUID AS variant_id,
            (j.value->>'product_id')::UUID AS product_id,
            ((j.value->>'quantity')::NUMERIC)::INTEGER AS quantity
        FROM pg_catalog.jsonb_array_elements(v_items) AS j(value)
        ORDER BY 2, 1
    LOOP
        SELECT v.* INTO STRICT v_variant
        FROM public.product_variants v
        WHERE v.id = v_line.variant_id AND v.product_id = v_line.product_id;

        IF v_line.quantity < v_variant.moq THEN
            RAISE EXCEPTION 'Quantity for SKU % is below minimum order quantity %.', v_variant.sku, v_variant.moq;
        END IF;

        IF (v_line.quantity - v_variant.moq) % v_variant.quantity_increment <> 0 THEN
            RAISE EXCEPTION 'Quantity for SKU % must be a valid multiple of the increment starting from the MOQ.', v_variant.sku;
        END IF;

        SELECT COALESCE(SUM(r.quantity), 0) INTO v_reserved
        FROM public.inventory_reservations r
        WHERE r.variant_id = v_line.variant_id
          AND r.status = 'active'
          AND r.expires_at > v_now;

        IF v_line.quantity > v_variant.stock_quantity::BIGINT - v_reserved THEN
            RAISE EXCEPTION 'Insufficient available stock for SKU %.', v_variant.sku;
        END IF;
    END LOOP;

    v_quote := public.compute_shipping_quote(v_items);

    IF (v_quote->>'quote_available')::BOOLEAN IS NOT TRUE THEN
        RAISE EXCEPTION '%', COALESCE(
            v_quote->>'error_message',
            'Shipping calculation unavailable for this order.'
        );
    END IF;

    v_subtotal := (v_quote->>'subtotal_amount')::NUMERIC;
    v_shipping_charge := (v_quote->>'shipping_charge')::NUMERIC;
    v_total := (v_quote->>'total_amount')::NUMERIC;

    IF v_total > v_max_amount THEN
        RAISE EXCEPTION 'Order total exceeds supported monetary range.';
    END IF;

    IF (v_quote->>'config_version')::INTEGER IS DISTINCT FROM v_expected_config_version
       OR v_shipping_charge IS DISTINCT FROM v_expected_shipping
       OR v_subtotal IS DISTINCT FROM v_expected_subtotal
       OR v_total IS DISTINCT FROM v_expected_total
       OR (v_quote->>'quote_hash') IS DISTINCT FROM v_expected_hash THEN
        RAISE EXCEPTION 'Checkout quote is stale: Shipping settings, product weights, cart contents, or prices changed. Please review the updated total.';
    END IF;

    v_lines_data := COALESCE(v_quote->'items', '[]'::jsonb);

    v_shipping_snapshot := pg_catalog.jsonb_build_object(
        'shipping_mode', v_quote->>'shipping_mode',
        'config_version', (v_quote->>'config_version')::INTEGER,
        'total_weight_g', v_quote->'total_weight_g',
        'weight_complete', (v_quote->>'weight_complete')::BOOLEAN,
        'weight_slab_g', v_quote->'weight_slab_g',
        'slab_count', v_quote->'slab_count',
        'fixed_charge', v_quote->'fixed_charge',
        'first_slab_charge', v_quote->'first_slab_charge',
        'additional_slab_charge', v_quote->'additional_slab_charge',
        'shipping_charge', v_shipping_charge
    );

    v_expiry := pg_catalog.clock_timestamp() + INTERVAL '15 minutes';

    INSERT INTO public.orders (
        profile_id,
        shipping_address_id,
        billing_address_id,
        shipping_address_snapshot,
        billing_address_snapshot,
        status,
        subtotal_amount,
        shipping_charge,
        total_amount,
        shipping_snapshot,
        idempotency_key,
        checkout_fingerprint,
        checkout_expires_at
    ) VALUES (
        p_customer_id,
        p_shipping_address_id,
        p_billing_address_id,
        v_shipping,
        v_billing,
        'pending',
        v_subtotal,
        v_shipping_charge,
        v_total,
        v_shipping_snapshot,
        p_idempotency_key,
        v_request,
        v_expiry
    ) RETURNING * INTO v_order;

    FOR v_line IN
        SELECT
            (j.value->>'variant_id')::UUID AS variant_id,
            (j.value->>'product_id')::UUID AS product_id,
            ((j.value->>'quantity')::NUMERIC)::INTEGER AS quantity,
            (j.value->>'effective_unit_price')::NUMERIC AS effective_price,
            (j.value->>'line_total')::NUMERIC AS line_total
        FROM pg_catalog.jsonb_array_elements(v_lines_data) AS j(value)
    LOOP
        SELECT p.* INTO STRICT v_product FROM public.products p WHERE p.id = v_line.product_id;
        SELECT v.* INTO STRICT v_variant FROM public.product_variants v WHERE v.id = v_line.variant_id AND v.product_id = v_line.product_id;

        INSERT INTO public.order_items (
            order_id,
            product_id,
            variant_id,
            product_name_snapshot,
            product_sku_snapshot,
            variant_sku_snapshot,
            variant_attributes_snapshot,
            quantity,
            purchase_price,
            line_total,
            unit_of_sale_snapshot,
            pieces_per_unit_snapshot
        ) VALUES (
            v_order.id,
            v_product.id,
            v_variant.id,
            v_product.name,
            v_product.sku,
            v_variant.sku,
            v_variant.attributes,
            v_line.quantity,
            v_line.effective_price,
            v_line.line_total,
            v_variant.unit_of_sale,
            v_variant.pieces_per_unit
        );

        INSERT INTO public.inventory_reservations (
            order_id,
            variant_id,
            quantity,
            status,
            expires_at
        ) VALUES (
            v_order.id,
            v_variant.id,
            v_line.quantity,
            'active',
            v_expiry
        );
    END LOOP;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'replayed', false,
        'order_id', v_order.id,
        'status', v_order.status,
        'subtotal_amount', v_subtotal,
        'shipping_charge', v_shipping_charge,
        'total_amount', v_total,
        'shipping_snapshot', v_shipping_snapshot,
        'expires_at', v_expiry
    );
END;
$$;

REVOKE ALL ON FUNCTION public.initiate_checkout_v2(UUID, UUID, UUID, UUID, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.initiate_checkout_v2(UUID, UUID, UUID, UUID, JSONB, JSONB) TO service_role;

CREATE OR REPLACE FUNCTION public.initiate_checkout(
    p_customer_id UUID,
    p_idempotency_key UUID,
    p_shipping_address_id UUID,
    p_billing_address_id UUID,
    p_items JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_order public.orders%ROWTYPE;
    v_item JSONB;
    v_items JSONB;
    v_request JSONB;
    v_product_id UUID;
    v_variant_id UUID;
    v_quantity NUMERIC;
    v_max_quantity CONSTANT INTEGER := 100000;
BEGIN
    IF p_customer_id IS NULL OR p_idempotency_key IS NULL THEN
        RAISE EXCEPTION 'Customer identity and idempotency key are required.';
    END IF;
    IF p_shipping_address_id IS NULL OR p_billing_address_id IS NULL THEN
        RAISE EXCEPTION 'Shipping and billing addresses are required.';
    END IF;
    IF pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Cart must be a JSON array.';
    END IF;
    IF pg_catalog.jsonb_array_length(p_items) NOT BETWEEN 1 AND 100
       OR pg_catalog.octet_length(p_items::TEXT) > 65536 THEN
        RAISE EXCEPTION 'Cart must contain 1 to 100 items and be at most 64 KiB.';
    END IF;

    FOR v_item IN SELECT j.value FROM pg_catalog.jsonb_array_elements(p_items) AS j(value) LOOP
        IF pg_catalog.jsonb_typeof(v_item) IS DISTINCT FROM 'object'
           OR pg_catalog.jsonb_typeof(v_item->'product_id') IS DISTINCT FROM 'string'
           OR pg_catalog.jsonb_typeof(v_item->'variant_id') IS DISTINCT FROM 'string'
           OR pg_catalog.jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'Each item requires product_id, variant_id and numeric quantity.';
        END IF;
        v_product_id := (v_item->>'product_id')::UUID;
        v_variant_id := (v_item->>'variant_id')::UUID;
        v_quantity := (v_item->>'quantity')::NUMERIC;
        IF v_quantity < 1 OR v_quantity > v_max_quantity OR v_quantity <> pg_catalog.trunc(v_quantity) THEN
            RAISE EXCEPTION 'Each quantity must be a positive integer no greater than %.', v_max_quantity;
        END IF;
    END LOOP;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.jsonb_array_elements(p_items) AS j(value)
        GROUP BY (j.value->>'variant_id')::UUID
        HAVING COUNT(DISTINCT (j.value->>'product_id')::UUID) > 1
    ) THEN
        RAISE EXCEPTION 'Conflicting product IDs for the same variant.';
    END IF;

    SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
            'product_id', q.product_id,
            'variant_id', q.variant_id,
            'quantity', q.quantity
        )
        ORDER BY q.product_id, q.variant_id
    )
    INTO v_items
    FROM (
        SELECT
            (j.value->>'product_id')::UUID AS product_id,
            (j.value->>'variant_id')::UUID AS variant_id,
            SUM((j.value->>'quantity')::NUMERIC) AS quantity
        FROM pg_catalog.jsonb_array_elements(p_items) AS j(value)
        GROUP BY 1, 2
    ) q;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.jsonb_array_elements(v_items) AS j(value)
        WHERE (j.value->>'quantity')::NUMERIC > v_max_quantity
    ) THEN
        RAISE EXCEPTION 'Aggregated quantity exceeds the per-variant limit.';
    END IF;

    v_request := pg_catalog.jsonb_build_object(
        'shipping_address_id', p_shipping_address_id,
        'billing_address_id', p_billing_address_id,
        'items', v_items
    );

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('alex_checkout:' || p_customer_id::TEXT || ':' || p_idempotency_key::TEXT, 0)
    );

    SELECT o.* INTO v_order
    FROM public.orders o
    WHERE o.profile_id = p_customer_id
      AND o.idempotency_key = p_idempotency_key
    FOR UPDATE;

    IF FOUND THEN
        IF v_order.checkout_fingerprint IS DISTINCT FROM v_request THEN
            RAISE EXCEPTION 'Idempotency key reused with conflicting checkout details.';
        END IF;

        RETURN pg_catalog.jsonb_build_object(
            'success', true,
            'replayed', true,
            'order_id', v_order.id,
            'status', CASE
                WHEN v_order.status = 'pending' AND v_order.checkout_expires_at <= pg_catalog.clock_timestamp() THEN 'expired'
                ELSE v_order.status
            END,
            'subtotal_amount', v_order.subtotal_amount,
            'shipping_charge', v_order.shipping_charge,
            'total_amount', v_order.total_amount,
            'shipping_snapshot', v_order.shipping_snapshot,
            'expires_at', v_order.checkout_expires_at
        );
    END IF;

    RAISE EXCEPTION 'Checkout quote confirmation is required. Use initiate_checkout_v2 after reviewing the authoritative shipping quote.';
END;
$$;

REVOKE ALL ON FUNCTION public.initiate_checkout(UUID, UUID, UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.initiate_checkout(UUID, UUID, UUID, UUID, JSONB) TO service_role;

-- ============================================================
-- 2. INTEGRATION TESTS USING TEMPORARY FIXTURES
-- ============================================================

DO $$
DECLARE
    v_admin_id UUID := gen_random_uuid();
    v_customer_id UUID := gen_random_uuid();
    v_address_id UUID;
    v_category_id UUID;
    v_prod_dozen_id UUID;
    v_var_dozen_id UUID;
    v_prod_pack_id UUID;
    v_var_pack_id UUID;
    v_prod_box_id UUID;
    v_var_box_id UUID;
    v_prod_noweight_id UUID;
    v_var_noweight_id UUID;
    v_prod_arch_id UUID;
    v_var_arch_id UUID;
    v_prod_bound_id UUID;
    v_var_bound_id UUID;
    v_hist_order_id UUID;
    v_idem_new UUID := gen_random_uuid();
    v_idem_legacy UUID := gen_random_uuid();
    v_idem_replay UUID := gen_random_uuid();
    v_quote JSONB;
    v_res JSONB;
    v_settings JSONB;
    v_expected_quote JSONB;
    v_order_rec RECORD;
    v_hist_rec RECORD;
    v_order_id UUID;
    v_mixed_items JSONB;
    v_boundary RECORD;
BEGIN
    -- 2A. Verify privilege surface
    IF has_function_privilege('anon', 'public.get_admin_shipping_settings()', 'EXECUTE')
       OR has_function_privilege('anon', 'public.update_shipping_settings(integer,text,numeric,numeric,numeric,numeric)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.compute_shipping_quote(jsonb)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.compute_shipping_quote(jsonb)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.initiate_checkout_v2(uuid,uuid,uuid,uuid,jsonb,jsonb)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.initiate_checkout_v2(uuid,uuid,uuid,uuid,jsonb,jsonb)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.initiate_checkout(uuid,uuid,uuid,uuid,jsonb)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.initiate_checkout(uuid,uuid,uuid,uuid,jsonb)', 'EXECUTE') THEN
        RAISE EXCEPTION 'Privilege test failed: restricted shipping or checkout RPCs have overly broad grants.';
    END IF;

    IF has_table_privilege('anon', 'public.shipping_settings', 'SELECT')
       OR has_table_privilege('authenticated', 'public.shipping_settings', 'INSERT')
       OR has_table_privilege('authenticated', 'public.shipping_settings', 'UPDATE')
       OR has_table_privilege('authenticated', 'public.shipping_settings', 'DELETE') THEN
        RAISE EXCEPTION 'Privilege test failed: direct mutation/anonymous access on shipping_settings must be revoked.';
    END IF;

    -- 2B. Create temporary admin, customer, address, category, products, variants, tiers, and historical order
    INSERT INTO auth.users (id, aud, role, email)
    VALUES
        (v_admin_id, 'authenticated', 'authenticated', 'test-admin-0022@example.invalid'),
        (v_customer_id, 'authenticated', 'authenticated', 'test-cust-0022@example.invalid');

    INSERT INTO public.admin_users (id) VALUES (v_admin_id);

    INSERT INTO public.profiles (id, email, full_name)
    VALUES (v_customer_id, 'test-cust-0022@example.invalid', 'Test Customer 0022')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.addresses (profile_id, first_name, last_name, line1, city, state, postal_code, country)
    VALUES (v_customer_id, 'Test', 'Buyer', '123 Wholesale St', 'Mumbai', 'MH', '400001', 'India')
    RETURNING id INTO v_address_id;

    INSERT INTO public.categories (slug, title, is_active)
    VALUES ('test-0022-cat', 'Test 0022 Category', true)
    RETURNING id INTO v_category_id;

    -- Product 1: Dozen unit (1 dozen = 12 pcs, selling unit weight_g = 250g, base price 200, tier 180 for qty >= 2)
    INSERT INTO public.products (category_id, name, slug, sku, price, stock_quantity, is_active, product_type)
    VALUES (v_category_id, 'Test Dozen Keychain', 'test-0022-dozen', 'TEST-0022-DOZ-1', 200.00, 100, true, 'simple')
    RETURNING id INTO v_prod_dozen_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active,
        moq, quantity_increment, unit_of_sale, pieces_per_unit, weight_g
    ) VALUES (
        v_prod_dozen_id, 'TEST-0022-DOZ-1', 200.00, 100, true, true,
        1, 1, 'dozen', 12, 250.0
    ) RETURNING id INTO v_var_dozen_id;

    INSERT INTO public.product_variant_price_tiers (variant_id, min_quantity, unit_price)
    VALUES (v_var_dozen_id, 2, 180.00);

    -- Product 2: Pack unit (1 pack = 6 pcs, selling unit weight_g = 300g, price 150)
    INSERT INTO public.products (category_id, name, slug, sku, price, stock_quantity, is_active, product_type)
    VALUES (v_category_id, 'Test Pack Stationery', 'test-0022-pack', 'TEST-0022-PCK-1', 150.00, 100, true, 'simple')
    RETURNING id INTO v_prod_pack_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active,
        moq, quantity_increment, unit_of_sale, pieces_per_unit, weight_g
    ) VALUES (
        v_prod_pack_id, 'TEST-0022-PCK-1', 150.00, 100, true, true,
        1, 1, 'pack', 6, 300.0
    ) RETURNING id INTO v_var_pack_id;

    -- Product 3: Box unit (1 box = 24 pcs, selling unit weight_g = 201g, price 300)
    INSERT INTO public.products (category_id, name, slug, sku, price, stock_quantity, is_active, product_type)
    VALUES (v_category_id, 'Test Box Compass', 'test-0022-box', 'TEST-0022-BOX-1', 300.00, 100, true, 'simple')
    RETURNING id INTO v_prod_box_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active,
        moq, quantity_increment, unit_of_sale, pieces_per_unit, weight_g
    ) VALUES (
        v_prod_box_id, 'TEST-0022-BOX-1', 300.00, 100, true, true,
        1, 1, 'box', 24, 201.0
    ) RETURNING id INTO v_var_box_id;

    -- Product 4: Missing weight product
    INSERT INTO public.products (category_id, name, slug, sku, price, stock_quantity, is_active, product_type)
    VALUES (v_category_id, 'Test Missing Weight Item', 'test-0022-noweight', 'TEST-0022-NW-1', 120.00, 50, true, 'simple')
    RETURNING id INTO v_prod_noweight_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active,
        moq, quantity_increment, unit_of_sale, pieces_per_unit, weight_g
    ) VALUES (
        v_prod_noweight_id, 'TEST-0022-NW-1', 120.00, 50, true, true,
        1, 1, 'piece', 1, NULL
    ) RETURNING id INTO v_var_noweight_id;

    -- Product 5: Archived product
    INSERT INTO public.products (category_id, name, slug, sku, price, stock_quantity, is_active, archived_at, product_type)
    VALUES (v_category_id, 'Test Archived Shipping Item', 'test-0022-arch', 'TEST-0022-ARCH-1', 90.00, 10, false, NOW(), 'simple')
    RETURNING id INTO v_prod_arch_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active,
        moq, quantity_increment, unit_of_sale, pieces_per_unit, weight_g
    ) VALUES (
        v_prod_arch_id, 'TEST-0022-ARCH-1', 90.00, 10, true, true,
        1, 1, 'piece', 1, 100.0
    ) RETURNING id INTO v_var_arch_id;

    -- Product 6: 1g unit weight fixture for exact boundary testing
    INSERT INTO public.products (category_id, name, slug, sku, price, stock_quantity, is_active, product_type)
    VALUES (v_category_id, 'Test 1g Boundary Item', 'test-0022-bound', 'TEST-0022-BND-1', 10.00, 10000, true, 'simple')
    RETURNING id INTO v_prod_bound_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active,
        moq, quantity_increment, unit_of_sale, pieces_per_unit, weight_g
    ) VALUES (
        v_prod_bound_id, 'TEST-0022-BND-1', 10.00, 10000, true, true,
        1, 1, 'piece', 1, 1.0
    ) RETURNING id INTO v_var_bound_id;

    -- Historical order fixture before weight-based shipping changes
    INSERT INTO public.orders (
        profile_id, status, payment_status, subtotal_amount, shipping_charge, total_amount, shipping_snapshot
    ) VALUES (
        v_customer_id, 'confirmed', 'captured', 500.00, 100.00, 600.00, NULL
    ) RETURNING id INTO v_hist_order_id;

    v_mixed_items := jsonb_build_array(
        jsonb_build_object('product_id', v_prod_dozen_id, 'variant_id', v_var_dozen_id, 'quantity', 2),
        jsonb_build_object('product_id', v_prod_pack_id, 'variant_id', v_var_pack_id, 'quantity', 1),
        jsonb_build_object('product_id', v_prod_box_id, 'variant_id', v_var_box_id, 'quantity', 1)
    );

    -- 2C. Unauthorized access checks
    PERFORM set_config('request.jwt.claim.sub', v_customer_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_customer_id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;

    IF EXISTS (SELECT 1 FROM public.shipping_settings) THEN
        RAISE EXCEPTION 'Non-admin authenticated user must not read shipping_settings via RLS.';
    END IF;

    BEGIN
        PERFORM public.get_admin_shipping_settings();
        RAISE EXCEPTION 'Expected non-admin get_admin_shipping_settings to fail.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Unauthorized:%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.update_shipping_settings(1, 'fixed', 150.00, NULL, NULL, NULL);
        RAISE EXCEPTION 'Expected non-admin update_shipping_settings to fail.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Unauthorized:%' THEN RAISE; END IF;
    END;

    -- Empty cart must not produce payable shipping quote
    v_quote := public.get_shipping_quote('[]'::jsonb);
    IF (v_quote->>'quote_available')::boolean IS NOT FALSE
       OR (v_quote->>'is_empty')::boolean IS NOT TRUE
       OR (v_quote->'shipping_charge') <> 'null'::jsonb THEN
        RAISE EXCEPTION 'Empty cart must not produce payable shipping quote: %', v_quote;
    END IF;

    -- Default fixed ₹100 shipping works even with missing-weight product
    v_quote := public.get_shipping_quote(jsonb_build_array(
        jsonb_build_object('product_id', v_prod_noweight_id, 'variant_id', v_var_noweight_id, 'quantity', 1)
    ));
    IF (v_quote->>'quote_available')::boolean IS NOT TRUE
       OR (v_quote->>'shipping_mode') IS DISTINCT FROM 'fixed'
       OR (v_quote->>'shipping_charge')::numeric IS DISTINCT FROM 100.00
       OR (v_quote->>'weight_complete')::boolean IS NOT FALSE
       OR (v_quote->'total_weight_g') <> 'null'::jsonb THEN
        RAISE EXCEPTION 'Fixed mode should return ₹100 shipping even when weights are missing: %', v_quote;
    END IF;

    RESET ROLE;

    -- 2D. Admin settings validation, optimistic locking, and updates
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;

    v_settings := public.get_admin_shipping_settings();
    IF (v_settings->>'shipping_mode') IS DISTINCT FROM 'fixed'
       OR (v_settings->>'fixed_charge')::numeric IS DISTINCT FROM 100.00
       OR (v_settings->>'config_version')::integer IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'Unexpected initial shipping settings: %', v_settings;
    END IF;

    -- Reject switching to weight_based without complete rates
    BEGIN
        PERFORM public.update_shipping_settings(1, 'weight_based', 100.00, NULL, 60.00, 40.00);
        RAISE EXCEPTION 'Expected missing weight_slab_g to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE '%required before activating weight-based shipping%' THEN RAISE; END IF;
    END;

    -- Reject negative/zero/over-precision values
    BEGIN
        PERFORM public.update_shipping_settings(1, 'weight_based', -10.00, 500, 60.00, 40.00);
        RAISE EXCEPTION 'Expected negative fixed_charge to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE '%finite non-negative%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.update_shipping_settings(1, 'weight_based', 100.00, 0, 60.00, 40.00);
        RAISE EXCEPTION 'Expected zero weight_slab_g to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE '%positive finite number%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.update_shipping_settings(1, 'weight_based', 100.00, 500, 60.123, 40.00);
        RAISE EXCEPTION 'Expected >2 decimal charge to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE '%at most 2 decimal places%' THEN RAISE; END IF;
    END;

    -- Valid update to weight_based mode using illustrative test fixture rates (500g slab, ₹60 first, ₹40 additional)
    v_settings := public.update_shipping_settings(1, 'weight_based', 100.00, 500, 60.00, 40.00);
    IF (v_settings->>'config_version')::integer IS DISTINCT FROM 2
       OR (v_settings->>'shipping_mode') IS DISTINCT FROM 'weight_based' THEN
        RAISE EXCEPTION 'Expected version 2 weight_based settings: %', v_settings;
    END IF;

    -- Stale expected version must be rejected
    BEGIN
        PERFORM public.update_shipping_settings(1, 'fixed', 120.00, 500, 60.00, 40.00);
        RAISE EXCEPTION 'Expected stale config_version 1 to fail.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE '%updated by another administrator%' THEN RAISE; END IF;
    END;

    RESET ROLE;

    -- 2E. Weight slab boundary tests
    FOR v_boundary IN
        SELECT * FROM (VALUES
            (100, 1, 60.00),
            (500, 1, 60.00),
            (501, 2, 100.00),
            (1000, 2, 100.00),
            (1001, 3, 140.00),
            (1500, 3, 140.00),
            (2000, 4, 180.00),
            (5000, 10, 420.00)
        ) AS t(qty_g, expected_slabs, expected_charge)
    LOOP
        v_quote := public.get_shipping_quote(jsonb_build_array(
            jsonb_build_object('product_id', v_prod_bound_id, 'variant_id', v_var_bound_id, 'quantity', v_boundary.qty_g)
        ));
        IF (v_quote->>'quote_available')::boolean IS NOT TRUE
           OR (v_quote->>'total_weight_g')::numeric IS DISTINCT FROM v_boundary.qty_g
           OR (v_quote->>'slab_count')::integer IS DISTINCT FROM v_boundary.expected_slabs
           OR (v_quote->>'shipping_charge')::numeric IS DISTINCT FROM v_boundary.expected_charge THEN
            RAISE EXCEPTION 'Slab boundary mismatch for % g (expected slabs=%, charge=%): %',
                v_boundary.qty_g, v_boundary.expected_slabs, v_boundary.expected_charge, v_quote;
        END IF;
    END LOOP;

    -- 2F. Mixed cart weight + selling-unit weight + bulk pricing compatibility (no pieces_per_unit weight multiplication)
    -- Dozen: qty 2 * 250g = 500g; bulk tier qty >= 2 -> ₹180 * 2 = ₹360
    -- Pack:  qty 1 * 300g = 300g; ₹150 * 1 = ₹150
    -- Box:   qty 1 * 201g = 201g; ₹300 * 1 = ₹300
    -- Total weight = 1001g -> 3 slabs -> ₹140 shipping; Subtotal = ₹810; Total = ₹950
    v_quote := public.get_shipping_quote(v_mixed_items);
    IF (v_quote->>'quote_available')::boolean IS NOT TRUE
       OR (v_quote->>'total_weight_g')::numeric IS DISTINCT FROM 1001
       OR (v_quote->>'slab_count')::integer IS DISTINCT FROM 3
       OR (v_quote->>'subtotal_amount')::numeric IS DISTINCT FROM 810.00
       OR (v_quote->>'shipping_charge')::numeric IS DISTINCT FROM 140.00
       OR (v_quote->>'total_amount')::numeric IS DISTINCT FROM 950.00 THEN
        RAISE EXCEPTION 'Mixed wholesale cart quote mismatch: %', v_quote;
    END IF;

    -- 2G. Missing weight & archived item handling in weight-based mode
    v_quote := public.get_shipping_quote(jsonb_build_array(
        jsonb_build_object('product_id', v_prod_dozen_id, 'variant_id', v_var_dozen_id, 'quantity', 1),
        jsonb_build_object('product_id', v_prod_noweight_id, 'variant_id', v_var_noweight_id, 'quantity', 1)
    ));
    IF (v_quote->>'quote_available')::boolean IS NOT FALSE
       OR (v_quote->'shipping_charge') <> 'null'::jsonb
       OR jsonb_array_length(v_quote->'missing_weight_items') <> 1 THEN
        RAISE EXCEPTION 'Weight-based quote must fail when any item misses weight: %', v_quote;
    END IF;

    v_quote := public.get_shipping_quote(jsonb_build_array(
        jsonb_build_object('product_id', v_prod_arch_id, 'variant_id', v_var_arch_id, 'quantity', 1)
    ));
    IF (v_quote->>'quote_available')::boolean IS NOT FALSE
       OR jsonb_array_length(v_quote->'unavailable_items') <> 1
       OR (v_quote->'unavailable_items'->0) ? 'product_name'
       OR (v_quote->'unavailable_items'->0) ? 'sku'
       OR (v_quote->'unavailable_items'->0->>'product_id')::uuid IS DISTINCT FROM v_prod_arch_id
       OR (v_quote->'unavailable_items'->0->>'variant_id')::uuid IS DISTINCT FROM v_var_arch_id
       OR (v_quote->'unavailable_items'->0->>'message') IS DISTINCT FROM 'Unavailable Product' THEN
        RAISE EXCEPTION 'Archived product must not produce available shipping quote or leak metadata: %', v_quote;
    END IF;

    -- 2H. Checkout rejections (missing weight, archived item, legacy v1 bypass & validation, stale quote)
    v_quote := public.get_shipping_quote(v_mixed_items);
    v_expected_quote := jsonb_build_object(
        'config_version', (v_quote->>'config_version')::integer,
        'shipping_charge', (v_quote->>'shipping_charge')::numeric,
        'subtotal_amount', (v_quote->>'subtotal_amount')::numeric,
        'total_amount', (v_quote->>'total_amount')::numeric,
        'quote_hash', v_quote->>'quote_hash'
    );

    -- Legacy 5-arg initiate_checkout preserves conflicting product ID and aggregated quantity checks
    BEGIN
        PERFORM public.initiate_checkout(
            v_customer_id,
            v_idem_legacy,
            v_address_id,
            v_address_id,
            jsonb_build_array(
                jsonb_build_object('product_id', v_prod_dozen_id, 'variant_id', v_var_dozen_id, 'quantity', 1),
                jsonb_build_object('product_id', v_prod_pack_id, 'variant_id', v_var_dozen_id, 'quantity', 1)
            )
        );
        RAISE EXCEPTION 'Legacy initiate_checkout must reject conflicting product IDs for the same variant.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Conflicting product IDs%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.initiate_checkout(
            v_customer_id,
            v_idem_legacy,
            v_address_id,
            v_address_id,
            jsonb_build_array(
                jsonb_build_object('product_id', v_prod_dozen_id, 'variant_id', v_var_dozen_id, 'quantity', 60000),
                jsonb_build_object('product_id', v_prod_dozen_id, 'variant_id', v_var_dozen_id, 'quantity', 50000)
            )
        );
        RAISE EXCEPTION 'Legacy initiate_checkout must reject aggregated quantities above limit.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Aggregated quantity exceeds%' THEN RAISE; END IF;
    END;

    -- Legacy 5-arg initiate_checkout must reject new order creation
    BEGIN
        PERFORM public.initiate_checkout(v_customer_id, v_idem_legacy, v_address_id, v_address_id, v_mixed_items);
        RAISE EXCEPTION 'Legacy initiate_checkout must reject bypassing quote confirmation.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Checkout quote confirmation is required%' THEN RAISE; END IF;
    END;

    -- Missing weight item rejected in weight-based mode checkout
    BEGIN
        PERFORM public.initiate_checkout_v2(
            v_customer_id, gen_random_uuid(), v_address_id, v_address_id,
            jsonb_build_array(jsonb_build_object('product_id', v_prod_noweight_id, 'variant_id', v_var_noweight_id, 'quantity', 1)),
            v_expected_quote
        );
        RAISE EXCEPTION 'Checkout must reject missing weight in weight_based mode.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE '%missing valid weight%' THEN RAISE; END IF;
    END;

    -- Archived product rejected in checkout
    BEGIN
        PERFORM public.initiate_checkout_v2(
            v_customer_id, gen_random_uuid(), v_address_id, v_address_id,
            jsonb_build_array(jsonb_build_object('product_id', v_prod_arch_id, 'variant_id', v_var_arch_id, 'quantity', 1)),
            v_expected_quote
        );
        RAISE EXCEPTION 'Checkout must reject archived product.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Product % is unavailable%' THEN RAISE; END IF;
    END;

    -- Tampered / stale quote rejected before order creation
    BEGIN
        PERFORM public.initiate_checkout_v2(
            v_customer_id, gen_random_uuid(), v_address_id, v_address_id,
            v_mixed_items,
            jsonb_set(v_expected_quote, '{shipping_charge}', '100.00'::jsonb)
        );
        RAISE EXCEPTION 'Checkout must reject stale/tampered shipping quote.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Checkout quote is stale:%' THEN RAISE; END IF;
    END;

    -- 2I. Authoritative order creation, shipping_snapshot, idempotent retry, and historical immutability
    v_res := public.initiate_checkout_v2(
        v_customer_id, v_idem_new, v_address_id, v_address_id,
        v_mixed_items, v_expected_quote
    );
    v_order_id := (v_res->>'order_id')::uuid;

    IF (v_res->>'replayed')::boolean IS NOT FALSE
       OR (v_res->>'subtotal_amount')::numeric IS DISTINCT FROM 810.00
       OR (v_res->>'shipping_charge')::numeric IS DISTINCT FROM 140.00
       OR (v_res->>'total_amount')::numeric IS DISTINCT FROM 950.00 THEN
        RAISE EXCEPTION 'Unexpected checkout result: %', v_res;
    END IF;

    SELECT subtotal_amount, shipping_charge, total_amount, shipping_snapshot
    INTO STRICT v_order_rec
    FROM public.orders
    WHERE id = v_order_id;

    IF v_order_rec.subtotal_amount IS DISTINCT FROM 810.00
       OR v_order_rec.shipping_charge IS DISTINCT FROM 140.00
       OR v_order_rec.total_amount IS DISTINCT FROM 950.00
       OR v_order_rec.shipping_snapshot->>'shipping_mode' IS DISTINCT FROM 'weight_based'
       OR (v_order_rec.shipping_snapshot->>'config_version')::integer IS DISTINCT FROM 2
       OR (v_order_rec.shipping_snapshot->>'total_weight_g')::numeric IS DISTINCT FROM 1001
       OR (v_order_rec.shipping_snapshot->>'weight_slab_g')::numeric IS DISTINCT FROM 500
       OR (v_order_rec.shipping_snapshot->>'slab_count')::integer IS DISTINCT FROM 3
       OR (v_order_rec.shipping_snapshot->>'first_slab_charge')::numeric IS DISTINCT FROM 60.00
       OR (v_order_rec.shipping_snapshot->>'additional_slab_charge')::numeric IS DISTINCT FROM 40.00
       OR (v_order_rec.shipping_snapshot->>'shipping_charge')::numeric IS DISTINCT FROM 140.00 THEN
        RAISE EXCEPTION 'Order shipping snapshot mismatch: %', v_order_rec.shipping_snapshot;
    END IF;

    -- Admin changes shipping rates AFTER order creation
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;

    v_settings := public.update_shipping_settings(2, 'weight_based', 100.00, 500, 250.00, 100.00);
    IF (v_settings->>'config_version')::integer IS DISTINCT FROM 3 THEN
        RAISE EXCEPTION 'Expected config_version 3.';
    END IF;

    RESET ROLE;

    -- Previous quote (v2) must now be rejected for any NEW idempotency key
    BEGIN
        PERFORM public.initiate_checkout_v2(
            v_customer_id, v_idem_replay, v_address_id, v_address_id,
            v_mixed_items, v_expected_quote
        );
        RAISE EXCEPTION 'Expected stale v2 quote to be rejected after v3 rate change.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Checkout quote is stale:%' THEN RAISE; END IF;
    END;

    -- Idempotent retry with SAME idempotency_key (v_idem_new) MUST return stored ₹140 shipping / ₹950 total without recalculation
    v_res := public.initiate_checkout_v2(
        v_customer_id, v_idem_new, v_address_id, v_address_id,
        v_mixed_items, v_expected_quote
    );
    IF (v_res->>'replayed')::boolean IS NOT TRUE
       OR (v_res->>'shipping_charge')::numeric IS DISTINCT FROM 140.00
       OR (v_res->>'total_amount')::numeric IS DISTINCT FROM 950.00 THEN
        RAISE EXCEPTION 'Idempotent retry must not recalculate order totals: %', v_res;
    END IF;

    -- Historical order and previously created order must remain completely unchanged
    SELECT subtotal_amount, shipping_charge, total_amount, shipping_snapshot
    INTO STRICT v_hist_rec
    FROM public.orders
    WHERE id = v_hist_order_id;

    IF v_hist_rec.subtotal_amount IS DISTINCT FROM 500.00
       OR v_hist_rec.shipping_charge IS DISTINCT FROM 100.00
       OR v_hist_rec.total_amount IS DISTINCT FROM 600.00
       OR v_hist_rec.shipping_snapshot IS NOT NULL THEN
        RAISE EXCEPTION 'Historical order totals/snapshot must remain untouched: %', v_hist_rec;
    END IF;

    SELECT subtotal_amount, shipping_charge, total_amount, shipping_snapshot
    INTO STRICT v_order_rec
    FROM public.orders
    WHERE id = v_order_id;

    IF v_order_rec.shipping_charge IS DISTINCT FROM 140.00
       OR v_order_rec.total_amount IS DISTINCT FROM 950.00
       OR (v_order_rec.shipping_snapshot->>'config_version')::integer IS DISTINCT FROM 2 THEN
        RAISE EXCEPTION 'Created order must not be altered by subsequent shipping rate updates.';
    END IF;

    RAISE NOTICE 'Phase 13C.5 integration test passed all assertions.';
END
$$;

ROLLBACK;
