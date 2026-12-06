BEGIN;

-- 0010: Authenticated customer checkout foundation; backend-only until 0011.
-- Based on the deployed schema export (orders, order_items, profiles, addresses,
-- inventory_reservations, inventory_movements). No payment or COD implementation.

ALTER TABLE public.order_items
    ADD COLUMN variant_id UUID REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    ADD COLUMN variant_sku_snapshot TEXT,
    ADD COLUMN variant_attributes_snapshot JSONB,
    ADD COLUMN line_total NUMERIC(10,2);

ALTER TABLE public.orders
    ADD COLUMN idempotency_key UUID,
    ADD COLUMN checkout_fingerprint JSONB,
    ADD COLUMN shipping_address_snapshot JSONB,
    ADD COLUMN billing_address_snapshot JSONB,
    ADD COLUMN subtotal_amount NUMERIC(10,2),
    ADD COLUMN shipping_charge NUMERIC(10,2),
    ADD COLUMN checkout_expires_at TIMESTAMPTZ,
    ADD CONSTRAINT orders_idempotency_profile_unique UNIQUE (profile_id, idempotency_key),
    ADD CONSTRAINT orders_checkout_metadata_check CHECK (
        idempotency_key IS NULL OR (
            checkout_fingerprint IS NOT NULL AND shipping_address_snapshot IS NOT NULL
            AND billing_address_snapshot IS NOT NULL AND checkout_expires_at IS NOT NULL
            AND subtotal_amount IS NOT NULL AND subtotal_amount >= 0
            AND shipping_charge IS NOT NULL AND shipping_charge >= 0
            AND total_amount = subtotal_amount + shipping_charge
        )
    );

-- Legacy rows are intentionally not backfilled with invented snapshots or fees.
-- Existing status is TEXT without an enum/check; new checkout orders use pending,
-- cancelled and expired. Migration 0011 will define paid/reconciliation transitions.
CREATE INDEX idx_orders_pending_checkout_expiry
    ON public.orders (checkout_expires_at, id)
    WHERE status = 'pending' AND idempotency_key IS NOT NULL;

-- Keep existing customer/admin SELECT policies. Admin mutations must use protected
-- backend operations in future; no browser role may directly write these tables.
REVOKE ALL PRIVILEGES ON TABLE public.orders, public.order_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.orders, public.order_items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.orders, public.order_items TO service_role;

-- Also remove any explicitly granted column privileges, which table revokes alone
-- would not remove. Verify the effective privileges (including inherited grants).
DO $$
DECLARE
    t TEXT;
    cols TEXT;
    r TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['orders', 'order_items'] LOOP
        SELECT pg_catalog.string_agg(pg_catalog.quote_ident(a.attname), ', ' ORDER BY a.attnum)
          INTO cols
        FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = pg_catalog.to_regclass('public.' || t)
          AND a.attnum > 0 AND NOT a.attisdropped;
        EXECUTE pg_catalog.format(
            'REVOKE INSERT (%s), UPDATE (%s), REFERENCES (%s) ON TABLE public.%I FROM PUBLIC, anon, authenticated',
            cols, cols, cols, t);
        EXECUTE pg_catalog.format('REVOKE SELECT (%s) ON TABLE public.%I FROM PUBLIC, anon', cols, t);
        FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
            IF pg_catalog.has_any_column_privilege(r, 'public.' || t, 'INSERT')
               OR pg_catalog.has_any_column_privilege(r, 'public.' || t, 'UPDATE')
               OR pg_catalog.has_table_privilege(r, 'public.' || t, 'DELETE')
               OR pg_catalog.has_table_privilege(r, 'public.' || t, 'TRUNCATE') THEN
                RAISE EXCEPTION 'Unexpected effective write privilege: % on %', r, t;
            END IF;
        END LOOP;
        IF pg_catalog.has_any_column_privilege('anon', 'public.' || t, 'SELECT') THEN
            RAISE EXCEPTION 'Unexpected anonymous read privilege on %', t;
        END IF;
    END LOOP;
END;
$$;

CREATE FUNCTION public.initiate_checkout(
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
    v_address_id UUID;
    v_address public.addresses%ROWTYPE;
    v_shipping JSONB;
    v_billing JSONB;
    v_product public.products%ROWTYPE;
    v_variant public.product_variants%ROWTYPE;
    v_line RECORD;
    v_reserved BIGINT;
    v_subtotal NUMERIC := 0;
    v_line_total NUMERIC;
    v_shipping_charge CONSTANT NUMERIC := 100.00;
    v_total NUMERIC;
    v_now TIMESTAMPTZ;
    v_expiry TIMESTAMPTZ;
    v_max_amount CONSTANT NUMERIC := 99999999.99;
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

    -- Validate EACH raw entry before aggregation. Never round fractional quantities.
    FOR v_item IN SELECT j.value FROM pg_catalog.jsonb_array_elements(p_items) AS j(value) LOOP
        IF pg_catalog.jsonb_typeof(v_item) IS DISTINCT FROM 'object'
           OR pg_catalog.jsonb_typeof(v_item->'product_id') IS DISTINCT FROM 'string'
           OR pg_catalog.jsonb_typeof(v_item->'variant_id') IS DISTINCT FROM 'string'
           OR pg_catalog.jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'Each item requires product_id, variant_id and numeric quantity.';
        END IF;
        -- UUID casts reject malformed strings; validated JSON types reject nulls.
        v_product_id := (v_item->>'product_id')::UUID;
        v_variant_id := (v_item->>'variant_id')::UUID;
        v_quantity := (v_item->>'quantity')::NUMERIC;
        IF v_quantity < 1 OR v_quantity > v_max_quantity OR v_quantity <> pg_catalog.trunc(v_quantity) THEN
            RAISE EXCEPTION 'Each quantity must be a positive integer no greater than %.', v_max_quantity;
        END IF;
    END LOOP;

    IF EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(p_items) AS j(value)
        GROUP BY (j.value->>'variant_id')::UUID
        HAVING COUNT(DISTINCT (j.value->>'product_id')::UUID) > 1
    ) THEN
        RAISE EXCEPTION 'Conflicting product IDs for the same variant.';
    END IF;

    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'product_id', q.product_id, 'variant_id', q.variant_id, 'quantity', q.quantity
    ) ORDER BY q.product_id, q.variant_id)
    INTO v_items
    FROM (
        SELECT (j.value->>'product_id')::UUID AS product_id,
               (j.value->>'variant_id')::UUID AS variant_id,
               SUM((j.value->>'quantity')::NUMERIC) AS quantity
        FROM pg_catalog.jsonb_array_elements(p_items) AS j(value)
        GROUP BY 1, 2
    ) q;
    IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_items) AS j(value)
               WHERE (j.value->>'quantity')::NUMERIC > v_max_quantity) THEN
        RAISE EXCEPTION 'Aggregated quantity exceeds the per-variant limit.';
    END IF;

    -- Fingerprint is a database-generated canonical JSONB request, not a caller hash.
    -- Address identity is by ID; retries return the original frozen snapshots even
    -- if a saved address has since been edited. Changed delivery intent = new key.
    v_request := pg_catalog.jsonb_build_object(
        'shipping_address_id', p_shipping_address_id,
        'billing_address_id', p_billing_address_id,
        'items', v_items);
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
        'alex_checkout:' || p_customer_id::TEXT || ':' || p_idempotency_key::TEXT, 0));

    SELECT o.* INTO v_order FROM public.orders o
    WHERE o.profile_id = p_customer_id AND o.idempotency_key = p_idempotency_key
    FOR UPDATE;
    IF FOUND THEN
        IF v_order.checkout_fingerprint IS DISTINCT FROM v_request THEN
            RAISE EXCEPTION 'Idempotency key reused with conflicting checkout details.';
        END IF;
        -- A retry NEVER creates or extends a reservation. Expired pending orders
        -- are reported as expired even before the cleanup worker persists expiry.
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'replayed', true, 'order_id', v_order.id,
            'status', CASE WHEN v_order.status = 'pending' AND v_order.checkout_expires_at <= pg_catalog.clock_timestamp()
                           THEN 'expired' ELSE v_order.status END,
            'subtotal_amount', v_order.subtotal_amount, 'shipping_charge', v_order.shipping_charge,
            'total_amount', v_order.total_amount, 'expires_at', v_order.checkout_expires_at);
    END IF;

    PERFORM 1 FROM public.profiles p WHERE p.id = p_customer_id FOR KEY SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Customer profile not found.'; END IF;

    -- Ownership and stable purchase-time address snapshots. Lock addresses in UUID order.
    FOR v_address_id IN SELECT DISTINCT x.id FROM (VALUES (p_shipping_address_id), (p_billing_address_id)) x(id) ORDER BY x.id LOOP
        SELECT a.* INTO v_address FROM public.addresses a
        WHERE a.id = v_address_id AND a.profile_id = p_customer_id FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Address not found or unauthorized.'; END IF;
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

    FOR v_product_id IN SELECT DISTINCT (j.value->>'product_id')::UUID
        FROM pg_catalog.jsonb_array_elements(v_items) AS j(value) ORDER BY 1 LOOP
        SELECT p.* INTO v_product FROM public.products p WHERE p.id = v_product_id FOR UPDATE;
        IF NOT FOUND OR v_product.is_active IS NOT TRUE THEN
            RAISE EXCEPTION 'Product % is unavailable.', v_product_id;
        END IF;
    END LOOP;
    FOR v_line IN SELECT (j.value->>'variant_id')::UUID AS variant_id,
                         (j.value->>'product_id')::UUID AS product_id
        FROM pg_catalog.jsonb_array_elements(v_items) AS j(value) ORDER BY 1 LOOP
        SELECT v.* INTO v_variant FROM public.product_variants v
        WHERE v.id = v_line.variant_id AND v.product_id = v_line.product_id FOR UPDATE;
        IF NOT FOUND OR v_variant.is_active IS NOT TRUE THEN
            RAISE EXCEPTION 'Variant % is unavailable or does not belong to the product.', v_line.variant_id;
        END IF;
    END LOOP;

    -- One database clock instant after ALL inventory locks. Admin stock changes and
    -- competing checkouts share the parent-first lock protocol. Releases can only
    -- reduce the reserved quantity. Payment finalization must obey the same protocol.
    v_now := pg_catalog.clock_timestamp();
    FOR v_line IN SELECT (j.value->>'variant_id')::UUID AS variant_id,
                         (j.value->>'product_id')::UUID AS product_id,
                         ((j.value->>'quantity')::NUMERIC)::INTEGER AS quantity
        FROM pg_catalog.jsonb_array_elements(v_items) AS j(value) LOOP
        SELECT v.* INTO STRICT v_variant FROM public.product_variants v
        WHERE v.id = v_line.variant_id AND v.product_id = v_line.product_id;
        SELECT COALESCE(SUM(r.quantity), 0) INTO v_reserved FROM public.inventory_reservations r
        WHERE r.variant_id = v_line.variant_id AND r.status = 'active' AND r.expires_at > v_now;
        IF v_line.quantity > v_variant.stock_quantity::BIGINT - v_reserved THEN
            RAISE EXCEPTION 'Insufficient available stock for SKU %.', v_variant.sku;
        END IF;
        IF v_variant.price IS NULL OR v_variant.price::TEXT IN ('NaN', 'Infinity', '-Infinity')
           OR v_variant.price < 0 OR v_variant.price <> pg_catalog.round(v_variant.price, 2) THEN
            RAISE EXCEPTION 'Invalid INR price for SKU %.', v_variant.sku;
        END IF;
        v_line_total := v_variant.price * v_line.quantity;
        v_subtotal := v_subtotal + v_line_total;
        IF v_subtotal + v_shipping_charge > v_max_amount THEN
            RAISE EXCEPTION 'Order total exceeds supported monetary range.';
        END IF;
    END LOOP;
    v_total := v_subtotal + v_shipping_charge;
    v_expiry := pg_catalog.clock_timestamp() + INTERVAL '15 minutes';

    INSERT INTO public.orders (profile_id, shipping_address_id, billing_address_id,
        shipping_address_snapshot, billing_address_snapshot, status, subtotal_amount,
        shipping_charge, total_amount, idempotency_key, checkout_fingerprint, checkout_expires_at)
    VALUES (p_customer_id, p_shipping_address_id, p_billing_address_id, v_shipping, v_billing,
        'pending', v_subtotal, v_shipping_charge, v_total, p_idempotency_key, v_request, v_expiry)
    RETURNING * INTO v_order;

    FOR v_line IN SELECT (j.value->>'variant_id')::UUID AS variant_id,
                         (j.value->>'product_id')::UUID AS product_id,
                         ((j.value->>'quantity')::NUMERIC)::INTEGER AS quantity
        FROM pg_catalog.jsonb_array_elements(v_items) AS j(value) LOOP
        SELECT p.* INTO STRICT v_product FROM public.products p WHERE p.id = v_line.product_id;
        SELECT v.* INTO STRICT v_variant FROM public.product_variants v
        WHERE v.id = v_line.variant_id AND v.product_id = v_line.product_id;
        INSERT INTO public.order_items (order_id, product_id, variant_id, product_name_snapshot,
            product_sku_snapshot, variant_sku_snapshot, variant_attributes_snapshot, quantity, purchase_price, line_total)
        VALUES (v_order.id, v_product.id, v_variant.id, v_product.name, v_product.sku,
            v_variant.sku, v_variant.attributes, v_line.quantity, v_variant.price, v_line.quantity * v_variant.price);
        INSERT INTO public.inventory_reservations (order_id, variant_id, quantity, status, expires_at)
        VALUES (v_order.id, v_variant.id, v_line.quantity, 'active', v_expiry);
    END LOOP;

    -- Physical stock and inventory_movements are deliberately untouched.
    RETURN pg_catalog.jsonb_build_object('success', true, 'replayed', false,
        'order_id', v_order.id, 'status', v_order.status, 'subtotal_amount', v_subtotal,
        'shipping_charge', v_shipping_charge, 'total_amount', v_total, 'expires_at', v_expiry);
END;
$$;

REVOKE ALL ON FUNCTION public.initiate_checkout(UUID, UUID, UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.initiate_checkout(UUID, UUID, UUID, UUID, JSONB) TO service_role;

-- Backend cancellation, only for orders created by this checkout foundation.
-- Order row serializes lifecycle with future payment finalization. No stock restoration.
CREATE FUNCTION public.release_reservation(p_order_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_order public.orders%ROWTYPE;
    v_expired BOOLEAN;
BEGIN
    SELECT o.* INTO v_order FROM public.orders o
    WHERE o.id = p_order_id AND o.idempotency_key IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Checkout order not found.'; END IF;
    IF v_order.status IN ('cancelled', 'expired') THEN RETURN; END IF;
    IF v_order.status <> 'pending' OR EXISTS (
        SELECT 1 FROM public.inventory_reservations r WHERE r.order_id = p_order_id AND r.status = 'consumed'
    ) THEN RAISE EXCEPTION 'Cannot release a finalized or consumed checkout.'; END IF;
    v_expired := v_order.checkout_expires_at <= pg_catalog.clock_timestamp();
    UPDATE public.inventory_reservations r
    SET status = CASE WHEN v_expired THEN 'expired' ELSE 'released' END,
        updated_at = pg_catalog.clock_timestamp()
    WHERE r.order_id = p_order_id AND r.status = 'active';
    UPDATE public.orders o SET status = CASE WHEN v_expired THEN 'expired' ELSE 'cancelled' END,
        updated_at = pg_catalog.clock_timestamp() WHERE o.id = p_order_id;
END;
$$;
REVOKE ALL ON FUNCTION public.release_reservation(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_reservation(UUID) TO service_role;

-- Process at most 100 orders per invocation. Return orders expired (not rows).
-- No scheduler in 0010. Availability excludes timed-out holds even before cleanup.
CREATE FUNCTION public.expire_stale_reservations()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_order_id UUID;
    v_count INTEGER := 0;
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    FOR v_order_id IN SELECT o.id FROM public.orders o
        WHERE o.idempotency_key IS NOT NULL AND o.status = 'pending'
          AND o.checkout_expires_at <= v_now
        ORDER BY o.checkout_expires_at, o.id LIMIT 100 FOR UPDATE OF o SKIP LOCKED
    LOOP
        -- Never expire a partially/fully consumed order. Future finalization must
        -- be atomic; such an inconsistent order requires manual reconciliation.
        IF EXISTS (SELECT 1 FROM public.inventory_reservations r
                   WHERE r.order_id = v_order_id AND r.status = 'consumed') THEN
            CONTINUE;
        END IF;
        UPDATE public.inventory_reservations r SET status = 'expired', updated_at = v_now
        WHERE r.order_id = v_order_id AND r.status = 'active';
        UPDATE public.orders o SET status = 'expired', updated_at = v_now WHERE o.id = v_order_id;
        v_count := v_count + 1;
    END LOOP;
    RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.expire_stale_reservations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_reservations() TO service_role;

-- Assert the intended effective RPC permissions. Includes inherited grants.
DO $$
DECLARE
    f TEXT;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'public.initiate_checkout(uuid,uuid,uuid,uuid,jsonb)',
        'public.release_reservation(uuid)', 'public.expire_stale_reservations()'
    ] LOOP
        IF pg_catalog.has_function_privilege('anon', f, 'EXECUTE')
           OR pg_catalog.has_function_privilege('authenticated', f, 'EXECUTE')
           OR NOT pg_catalog.has_function_privilege('service_role', f, 'EXECUTE') THEN
            RAISE EXCEPTION 'Unexpected checkout RPC privileges: %', f;
        END IF;
    END LOOP;
END;
$$;
COMMIT;
