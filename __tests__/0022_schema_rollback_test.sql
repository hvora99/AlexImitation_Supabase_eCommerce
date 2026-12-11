BEGIN;

-- ============================================================
-- 0022_weight_based_shipping.sql
-- Phase 13C.5: Admin-Configurable Weight-Based Shipping
--0022_schema_rollback_test.Sql
-- ============================================================

-- 1. PRE-FLIGHT CHECKS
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

-- ============================================================
-- 2. SINGLETON SHIPPING SETTINGS CONFIGURATION
-- ============================================================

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

-- Preserve default fixed INR 100.00 shipping charge without activating illustrative rates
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

-- ============================================================
-- 3. ORDER SHIPPING SNAPSHOT COLUMN
-- ============================================================

ALTER TABLE public.orders
    ADD COLUMN shipping_snapshot JSONB;

REVOKE INSERT (shipping_snapshot), UPDATE (shipping_snapshot), REFERENCES (shipping_snapshot)
    ON TABLE public.orders FROM PUBLIC, anon, authenticated;
REVOKE SELECT (shipping_snapshot)
    ON TABLE public.orders FROM PUBLIC, anon;

-- ============================================================
-- 4. ADMIN SHIPPING SETTINGS RPCS
-- ============================================================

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

-- ============================================================
-- 5. AUTHORITATIVE SHARED SHIPPING CALCULATION & QUOTATION RPCS
-- ============================================================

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
            -- Each variant.weight_g already represents one selling unit; never multiply by pieces_per_unit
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

-- ============================================================
-- 6. ATOMIC CHECKOUT INTEGRATION (INITIATE_CHECKOUT_V2 + GUARDED V1)
-- ============================================================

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

    -- Idempotent replay must return previously persisted order without recalculating current shipping rates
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

    -- Validate confirmed quote payload for new order creation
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

    -- Lock parent products first in deterministic order, then variants in deterministic order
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

    -- Share-lock singleton shipping settings so config_version cannot change mid-transaction
    PERFORM 1 FROM public.shipping_settings WHERE id = 1 FOR SHARE;

    v_now := pg_catalog.clock_timestamp();

    -- Validate wholesale rules & stock availability against locked variants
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

    -- Calculate subtotal, shipping charge, and quote hash via the single authoritative function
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

-- Preserve legacy 5-arg signature while preventing bypass of dynamic shipping & quote confirmation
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

    -- Allow idempotent replay of previously created orders without recalculating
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

ROLLBACK;
