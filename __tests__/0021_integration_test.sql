-- ============================================================
-- PHASE 13C.4 PREDEPLOYMENT INTEGRATION TEST FOR MIGRATION 0021
-- Run in Supabase SQL Editor. Ends cleanly in ROLLBACK.
-- Uses temporary fixtures with explicit SKUs (never invokes SKU generator).
-- ============================================================

BEGIN;

-- ============================================================
-- 1. APPLY MIGRATION 0021 DDL INSIDE TRANSACTION
-- ============================================================

DO $$
BEGIN
    IF to_regprocedure('public.is_admin(uuid)') IS NULL THEN
        RAISE EXCEPTION 'Pre-flight check failed: Required function public.is_admin(uuid) is missing.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'products'
    ) THEN
        RAISE EXCEPTION 'Pre-flight check failed: Table public.products is missing.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'archived_at'
    ) THEN
        RAISE EXCEPTION 'Pre-flight check failed: Column public.products.archived_at already exists.';
    END IF;
END
$$;

ALTER TABLE public.products
    ADD COLUMN archived_at TIMESTAMPTZ,
    ADD CONSTRAINT products_archived_not_active_check CHECK (
        archived_at IS NULL OR is_active = false
    );

CREATE INDEX idx_products_archived_at ON public.products (archived_at);

CREATE OR REPLACE FUNCTION public.prevent_activating_archived_product()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.archived_at IS NOT NULL AND NEW.is_active IS NOT FALSE THEN
        RAISE EXCEPTION 'Archived products cannot be active. Restore the product first before activating it.';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_prevent_activating_archived_product
BEFORE INSERT OR UPDATE ON public.products
FOR EACH ROW
EXECUTE FUNCTION public.prevent_activating_archived_product();

CREATE OR REPLACE FUNCTION public.archive_product(p_product_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_product public.products%ROWTYPE;
    v_var RECORD;
    v_variant_ids UUID[] := ARRAY[]::UUID[];
    v_now TIMESTAMPTZ;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can archive products.';
    END IF;

    IF p_product_id IS NULL THEN
        RAISE EXCEPTION 'Product ID is required.';
    END IF;

    SELECT * INTO v_product
    FROM public.products
    WHERE id = p_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', p_product_id;
    END IF;

    FOR v_var IN
        SELECT id
        FROM public.product_variants
        WHERE product_id = p_product_id
        ORDER BY id
        FOR UPDATE
    LOOP
        v_variant_ids := pg_catalog.array_append(v_variant_ids, v_var.id);
    END LOOP;

    IF v_product.archived_at IS NOT NULL THEN
        RAISE EXCEPTION 'Product is already archived.';
    END IF;

    IF pg_catalog.array_length(v_variant_ids, 1) IS NOT NULL AND EXISTS (
        SELECT 1
        FROM public.inventory_reservations r
        WHERE r.variant_id = ANY(v_variant_ids)
          AND r.status = 'active'
    ) THEN
        RAISE EXCEPTION 'Cannot archive a product with unresolved active inventory reservations.';
    END IF;

    v_now := pg_catalog.clock_timestamp();

    UPDATE public.products
    SET is_active = false,
        archived_at = v_now,
        updated_at = v_now
    WHERE id = p_product_id;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'product_id', p_product_id,
        'archived_at', v_now,
        'is_active', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.archive_product(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.archive_product(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.restore_product(p_product_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_product public.products%ROWTYPE;
    v_now TIMESTAMPTZ;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can restore products.';
    END IF;

    IF p_product_id IS NULL THEN
        RAISE EXCEPTION 'Product ID is required.';
    END IF;

    SELECT * INTO v_product
    FROM public.products
    WHERE id = p_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', p_product_id;
    END IF;

    PERFORM 1
    FROM public.product_variants
    WHERE product_id = p_product_id
    ORDER BY id
    FOR UPDATE;

    IF v_product.archived_at IS NULL THEN
        RAISE EXCEPTION 'Product is not archived.';
    END IF;

    v_now := pg_catalog.clock_timestamp();

    UPDATE public.products
    SET archived_at = NULL,
        is_active = false,
        updated_at = v_now
    WHERE id = p_product_id;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'product_id', p_product_id,
        'archived_at', NULL,
        'is_active', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.restore_product(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_product(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_product_deletion_eligibility(p_product_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_product public.products%ROWTYPE;
    v_var RECORD;
    v_variant_ids UUID[] := ARRAY[]::UUID[];
    v_variant_skus TEXT[] := ARRAY[]::TEXT[];
    v_has_stock BOOLEAN := false;
    v_has_inventory_movements BOOLEAN := false;
    v_has_inventory_reservations BOOLEAN := false;
    v_has_order_history BOOLEAN := false;
    v_reasons TEXT[] := ARRAY[]::TEXT[];
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can check product deletion eligibility.';
    END IF;

    IF p_product_id IS NULL THEN
        RAISE EXCEPTION 'Product ID is required.';
    END IF;

    SELECT * INTO v_product
    FROM public.products
    WHERE id = p_product_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', p_product_id;
    END IF;

    IF v_product.stock_quantity <> 0 THEN
        v_has_stock := true;
    END IF;

    FOR v_var IN
        SELECT id, sku, stock_quantity
        FROM public.product_variants
        WHERE product_id = p_product_id
        ORDER BY id
    LOOP
        v_variant_ids := pg_catalog.array_append(v_variant_ids, v_var.id);
        v_variant_skus := pg_catalog.array_append(v_variant_skus, v_var.sku);
        IF v_var.stock_quantity <> 0 THEN
            v_has_stock := true;
        END IF;
    END LOOP;

    IF pg_catalog.array_length(v_variant_ids, 1) IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM public.inventory_movements im
            WHERE im.variant_id = ANY(v_variant_ids)
        ) INTO v_has_inventory_movements;

        SELECT EXISTS (
            SELECT 1 FROM public.inventory_reservations ir
            WHERE ir.variant_id = ANY(v_variant_ids)
        ) INTO v_has_inventory_reservations;
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.order_items oi
        WHERE oi.product_id = p_product_id
           OR (pg_catalog.array_length(v_variant_ids, 1) IS NOT NULL AND oi.variant_id = ANY(v_variant_ids))
           OR oi.product_sku_snapshot = v_product.sku
           OR oi.variant_sku_snapshot = v_product.sku
           OR (
               pg_catalog.array_length(v_variant_skus, 1) IS NOT NULL
               AND (
                   oi.product_sku_snapshot = ANY(v_variant_skus)
                   OR oi.variant_sku_snapshot = ANY(v_variant_skus)
               )
           )
    ) INTO v_has_order_history;

    IF v_has_stock THEN
        v_reasons := pg_catalog.array_append(v_reasons, 'Product or variant has non-zero stock.');
    END IF;
    IF v_has_inventory_movements THEN
        v_reasons := pg_catalog.array_append(v_reasons, 'Inventory movement history exists (including opening stock).');
    END IF;
    IF v_has_inventory_reservations THEN
        v_reasons := pg_catalog.array_append(v_reasons, 'Inventory reservation history exists.');
    END IF;
    IF v_has_order_history THEN
        v_reasons := pg_catalog.array_append(v_reasons, 'Order history references this product or variant.');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'product_id', p_product_id,
        'eligible', (pg_catalog.array_length(v_reasons, 1) IS NULL),
        'reasons', pg_catalog.to_jsonb(v_reasons),
        'has_stock', v_has_stock,
        'has_inventory_movements', v_has_inventory_movements,
        'has_inventory_reservations', v_has_inventory_reservations,
        'has_order_history', v_has_order_history
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_product_deletion_eligibility(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_product_deletion_eligibility(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_products_deletion_eligibility(p_product_ids UUID[])
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_id UUID;
    v_results JSONB := '[]'::jsonb;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can check product deletion eligibility.';
    END IF;

    IF p_product_ids IS NULL OR pg_catalog.array_length(p_product_ids, 1) IS NULL THEN
        RETURN '[]'::jsonb;
    END IF;

    FOREACH v_id IN ARRAY p_product_ids
    LOOP
        IF EXISTS (SELECT 1 FROM public.products WHERE id = v_id) THEN
            v_results := v_results || pg_catalog.jsonb_build_array(public.get_product_deletion_eligibility(v_id));
        END IF;
    END LOOP;

    RETURN v_results;
END;
$$;

REVOKE ALL ON FUNCTION public.get_products_deletion_eligibility(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_products_deletion_eligibility(UUID[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_product_permanently(p_product_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_product public.products%ROWTYPE;
    v_var RECORD;
    v_variant_ids UUID[] := ARRAY[]::UUID[];
    v_variant_skus TEXT[] := ARRAY[]::TEXT[];
    v_has_stock BOOLEAN := false;
    v_has_inventory_movements BOOLEAN := false;
    v_has_inventory_reservations BOOLEAN := false;
    v_has_order_history BOOLEAN := false;
    v_reasons TEXT[] := ARRAY[]::TEXT[];
    v_candidate_image_paths TEXT[] := ARRAY[]::TEXT[];
    v_orphan_image_paths TEXT[] := ARRAY[]::TEXT[];
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can permanently delete products.';
    END IF;

    IF p_product_id IS NULL THEN
        RAISE EXCEPTION 'Product ID is required.';
    END IF;

    SELECT * INTO v_product
    FROM public.products
    WHERE id = p_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', p_product_id;
    END IF;

    IF v_product.stock_quantity <> 0 THEN
        v_has_stock := true;
    END IF;

    FOR v_var IN
        SELECT id, sku, stock_quantity
        FROM public.product_variants
        WHERE product_id = p_product_id
        ORDER BY id
        FOR UPDATE
    LOOP
        v_variant_ids := pg_catalog.array_append(v_variant_ids, v_var.id);
        v_variant_skus := pg_catalog.array_append(v_variant_skus, v_var.sku);
        IF v_var.stock_quantity <> 0 THEN
            v_has_stock := true;
        END IF;
    END LOOP;

    IF pg_catalog.array_length(v_variant_ids, 1) IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM public.inventory_movements im
            WHERE im.variant_id = ANY(v_variant_ids)
        ) INTO v_has_inventory_movements;

        SELECT EXISTS (
            SELECT 1 FROM public.inventory_reservations ir
            WHERE ir.variant_id = ANY(v_variant_ids)
        ) INTO v_has_inventory_reservations;
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.order_items oi
        WHERE oi.product_id = p_product_id
           OR (pg_catalog.array_length(v_variant_ids, 1) IS NOT NULL AND oi.variant_id = ANY(v_variant_ids))
           OR oi.product_sku_snapshot = v_product.sku
           OR oi.variant_sku_snapshot = v_product.sku
           OR (
               pg_catalog.array_length(v_variant_skus, 1) IS NOT NULL
               AND (
                   oi.product_sku_snapshot = ANY(v_variant_skus)
                   OR oi.variant_sku_snapshot = ANY(v_variant_skus)
               )
           )
    ) INTO v_has_order_history;

    IF v_has_stock THEN
        v_reasons := pg_catalog.array_append(v_reasons, 'Product or variant has non-zero stock.');
    END IF;
    IF v_has_inventory_movements THEN
        v_reasons := pg_catalog.array_append(v_reasons, 'Inventory movement history exists (including opening stock).');
    END IF;
    IF v_has_inventory_reservations THEN
        v_reasons := pg_catalog.array_append(v_reasons, 'Inventory reservation history exists.');
    END IF;
    IF v_has_order_history THEN
        v_reasons := pg_catalog.array_append(v_reasons, 'Order history references this product or variant.');
    END IF;

    IF pg_catalog.array_length(v_reasons, 1) IS NOT NULL THEN
        RAISE EXCEPTION 'Permanent deletion prohibited: %', pg_catalog.array_to_string(v_reasons, ' ');
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT pi.url), ARRAY[]::TEXT[])
    INTO v_candidate_image_paths
    FROM public.product_images pi
    WHERE pi.product_id = p_product_id
      AND pi.url IS NOT NULL
      AND pg_catalog.btrim(pi.url) <> '';

    DELETE FROM public.products
    WHERE id = p_product_id;

    IF pg_catalog.array_length(v_candidate_image_paths, 1) IS NOT NULL THEN
        SELECT COALESCE(pg_catalog.array_agg(p.path ORDER BY p.path), ARRAY[]::TEXT[])
        INTO v_orphan_image_paths
        FROM pg_catalog.unnest(v_candidate_image_paths) AS p(path)
        WHERE NOT EXISTS (
            SELECT 1 FROM public.product_images pi
            WHERE pi.url = p.path
        );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'product_id', p_product_id,
        'deleted_sku', v_product.sku,
        'orphan_image_paths', pg_catalog.to_jsonb(v_orphan_image_paths)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_product_permanently(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_product_permanently(UUID) TO authenticated;

-- ============================================================
-- 2. INTEGRATION TESTS USING TEMPORARY FIXTURES
-- ============================================================

DO $$
DECLARE
    v_admin_id UUID := gen_random_uuid();
    v_customer_id UUID := gen_random_uuid();
    v_category_id UUID;
    v_order_id UUID;
    v_prod_archive_id UUID;
    v_var_archive_1_id UUID;
    v_var_archive_2_id UUID;
    v_prod_zero_mov_id UUID;
    v_var_zero_mov_id UUID;
    v_prod_res_id UUID;
    v_var_res_id UUID;
    v_res_id UUID;
    v_prod_zero_res_id UUID;
    v_var_zero_res_id UUID;
    v_zero_res_id UUID;
    v_prod_order_snap_id UUID;
    v_var_order_snap_id UUID;
    v_prod_unused_id UUID;
    v_var_unused_id UUID;
    v_prod_shared_img_id UUID;
    v_var_shared_img_id UUID;
    v_counter_before JSONB;
    v_counter_after JSONB;
    v_res JSONB;
    v_elig JSONB;
    v_batch JSONB;
    v_count INTEGER;
    v_var1_active BOOLEAN;
    v_var2_active BOOLEAN;
    v_prod_rec RECORD;
    v_var1_rec RECORD;
    v_var2_rec RECORD;
    v_cost_price NUMERIC;
    v_tier_min_qty INTEGER;
    v_tier_unit_price NUMERIC;
    v_image_url TEXT;
BEGIN
    -- 2A. Verify privilege surface on new RPCs
    IF has_function_privilege('anon', 'public.archive_product(uuid)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.restore_product(uuid)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.get_product_deletion_eligibility(uuid)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.get_products_deletion_eligibility(uuid[])', 'EXECUTE')
       OR has_function_privilege('anon', 'public.delete_product_permanently(uuid)', 'EXECUTE') THEN
        RAISE EXCEPTION 'Security test failed: anon must not have EXECUTE on admin archiving/deletion RPCs.';
    END IF;

    -- 2B. Create temporary admin & customer auth fixtures
    INSERT INTO auth.users (id, aud, role, email)
    VALUES
        (v_admin_id, 'authenticated', 'authenticated', 'test-admin-0021@example.invalid'),
        (v_customer_id, 'authenticated', 'authenticated', 'test-customer-0021@example.invalid');

    INSERT INTO public.admin_users (id) VALUES (v_admin_id);

    INSERT INTO public.categories (slug, title, is_active)
    VALUES ('test-0021-cat', 'Test 0021 Category', true)
    RETURNING id INTO v_category_id;

    -- Snapshot SKU counters before tests (must stay untouched)
    SELECT COALESCE(jsonb_object_agg(period, last_value), '{}'::jsonb)
    INTO v_counter_before
    FROM public.product_sku_counters;

    -- Fixture 1: Product with stock, two variants (one active, one inactive), image, tier, cost, movement, and order
    INSERT INTO public.products (
        category_id, name, slug, sku, description, price, stock_quantity, is_active, product_type
    ) VALUES (
        v_category_id, 'Test Archive Product', 'test-0021-archive', 'TEST-0021-ARCH-1',
        'Archive fixture', 100.00, 25, true, 'variable'
    ) RETURNING id INTO v_prod_archive_id;

    INSERT INTO public.product_variants (
        product_id, sku, attributes, price, stock_quantity, is_default, is_active,
        moq, quantity_increment, unit_of_sale, pieces_per_unit, mrp, hsn_code, gst_rate,
        weight_g, length_cm, width_cm, height_cm, is_fragile
    ) VALUES (
        v_prod_archive_id, 'TEST-0021-ARCH-V1', '{"color":"Gold"}'::jsonb, 100.00, 25, true, true,
        6, 6, 'pack', 6, 150.00, '9503', 18.00,
        250.5, 12.0, 8.5, 4.0, true
    ) RETURNING id INTO v_var_archive_1_id;

    INSERT INTO public.product_variants (
        product_id, sku, attributes, price, stock_quantity, is_default, is_active,
        moq, quantity_increment, unit_of_sale, pieces_per_unit,
        weight_g, length_cm, width_cm, height_cm, is_fragile
    ) VALUES (
        v_prod_archive_id, 'TEST-0021-ARCH-V2', '{"color":"Silver"}'::jsonb, 110.00, 0, false, false,
        1, 1, 'piece', 1,
        180.0, 10.0, 6.0, 3.0, false
    ) RETURNING id INTO v_var_archive_2_id;

    INSERT INTO public.product_variant_costs (variant_id, cost_price)
    VALUES (v_var_archive_1_id, 55.00);

    INSERT INTO public.product_variant_price_tiers (variant_id, min_quantity, unit_price)
    VALUES (v_var_archive_1_id, 12, 90.00);

    INSERT INTO public.product_images (product_id, url, alt_text, display_order)
    VALUES (v_prod_archive_id, 'test-0021/arch-img.jpg', 'Archive Image', 0);

    INSERT INTO public.inventory_movements (
        variant_id, movement_type, quantity, quantity_before, quantity_after, notes, created_by
    ) VALUES (
        v_var_archive_1_id, 'opening_stock', 25, 0, 25, 'Initial fixture stock', v_admin_id
    );

    INSERT INTO public.orders (status, total_amount)
    VALUES ('pending', 100.00)
    RETURNING id INTO v_order_id;

    INSERT INTO public.order_items (
        order_id, product_id, variant_id, product_name_snapshot, product_sku_snapshot,
        variant_sku_snapshot, quantity, purchase_price
    ) VALUES (
        v_order_id, v_prod_archive_id, v_var_archive_1_id, 'Test Archive Product',
        'TEST-0021-ARCH-1', 'TEST-0021-ARCH-V1', 1, 100.00
    );

    -- Fixture 2: Product with 0 stock + 0-qty opening_stock movement (must still block deletion)
    INSERT INTO public.products (
        category_id, name, slug, sku, price, stock_quantity, is_active, product_type
    ) VALUES (
        v_category_id, 'Test Zero Movement Product', 'test-0021-zero-mov', 'TEST-0021-ZMOV-1',
        50.00, 0, false, 'simple'
    ) RETURNING id INTO v_prod_zero_mov_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active
    ) VALUES (
        v_prod_zero_mov_id, 'TEST-0021-ZMOV-1', 50.00, 0, true, false
    ) RETURNING id INTO v_var_zero_mov_id;

    INSERT INTO public.inventory_movements (
        variant_id, movement_type, quantity, quantity_before, quantity_after, notes, created_by
    ) VALUES (
        v_var_zero_mov_id, 'opening_stock', 0, 0, 0, 'Zero opening stock still counts as history', v_admin_id
    );

    -- Fixture 3: Product with inventory reservation (initially active)
    INSERT INTO public.products (
        category_id, name, slug, sku, price, stock_quantity, is_active, product_type
    ) VALUES (
        v_category_id, 'Test Reservation Product', 'test-0021-res', 'TEST-0021-RES-1',
        75.00, 10, true, 'simple'
    ) RETURNING id INTO v_prod_res_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active
    ) VALUES (
        v_prod_res_id, 'TEST-0021-RES-1', 75.00, 10, true, true
    ) RETURNING id INTO v_var_res_id;

    INSERT INTO public.inventory_reservations (
        order_id, variant_id, quantity, status, expires_at
    ) VALUES (
        v_order_id, v_var_res_id, 2, 'active', NOW() + interval '15 minutes'
    ) RETURNING id INTO v_res_id;

    -- Fixture 3B: Zero-stock product with released reservation history only (no movements, no orders)
    INSERT INTO public.products (
        category_id, name, slug, sku, price, stock_quantity, is_active, product_type
    ) VALUES (
        v_category_id, 'Test Zero Stock Released Res', 'test-0021-zero-res', 'TEST-0021-ZRES-1',
        55.00, 0, false, 'simple'
    ) RETURNING id INTO v_prod_zero_res_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active
    ) VALUES (
        v_prod_zero_res_id, 'TEST-0021-ZRES-1', 55.00, 0, true, false
    ) RETURNING id INTO v_var_zero_res_id;

    INSERT INTO public.inventory_reservations (
        order_id, variant_id, quantity, status, expires_at
    ) VALUES (
        v_order_id, v_var_zero_res_id, 1, 'released', NOW() + interval '15 minutes'
    ) RETURNING id INTO v_zero_res_id;

    -- Fixture 4: Product referenced only by legacy SKU snapshot on order_items (product_id NULL)
    INSERT INTO public.products (
        category_id, name, slug, sku, price, stock_quantity, is_active, product_type
    ) VALUES (
        v_category_id, 'Test Legacy Order Snapshot', 'test-0021-snap', 'TEST-0021-SNAP-1',
        60.00, 0, false, 'simple'
    ) RETURNING id INTO v_prod_order_snap_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active
    ) VALUES (
        v_prod_order_snap_id, 'TEST-0021-SNAP-1', 60.00, 0, true, false
    ) RETURNING id INTO v_var_order_snap_id;

    INSERT INTO public.order_items (
        order_id, product_id, variant_id, product_name_snapshot, product_sku_snapshot,
        quantity, purchase_price
    ) VALUES (
        v_order_id, NULL, NULL, 'Test Legacy Order Snapshot', 'TEST-0021-SNAP-1', 1, 60.00
    );

    -- Fixture 5 & 6: Unused product eligible for deletion + another product sharing one image path
    INSERT INTO public.products (
        category_id, name, slug, sku, price, stock_quantity, is_active, product_type
    ) VALUES (
        v_category_id, 'Test Unused Product', 'test-0021-unused', 'TEST-0021-UNUSED-1',
        40.00, 0, false, 'simple'
    ) RETURNING id INTO v_prod_unused_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active
    ) VALUES (
        v_prod_unused_id, 'TEST-0021-UNUSED-1', 40.00, 0, true, false
    ) RETURNING id INTO v_var_unused_id;

    INSERT INTO public.product_variant_costs (variant_id, cost_price) VALUES (v_var_unused_id, 20.00);
    INSERT INTO public.product_variant_price_tiers (variant_id, min_quantity, unit_price) VALUES (v_var_unused_id, 5, 35.00);

    INSERT INTO public.products (
        category_id, name, slug, sku, price, stock_quantity, is_active, product_type
    ) VALUES (
        v_category_id, 'Test Shared Image Product', 'test-0021-shared', 'TEST-0021-SHARED-1',
        45.00, 0, true, 'simple'
    ) RETURNING id INTO v_prod_shared_img_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, stock_quantity, is_default, is_active
    ) VALUES (
        v_prod_shared_img_id, 'TEST-0021-SHARED-1', 45.00, 0, true, true
    ) RETURNING id INTO v_var_shared_img_id;

    INSERT INTO public.product_images (product_id, url, alt_text, display_order) VALUES
        (v_prod_unused_id, 'test-0021/unique-unused.jpg', 'Unique', 0),
        (v_prod_unused_id, 'test-0021/shared.jpg', 'Shared', 1),
        (v_prod_shared_img_id, 'test-0021/shared.jpg', 'Shared', 0);

    -- 2C. Test non-admin authorization rejection
    PERFORM set_config('request.jwt.claim.sub', v_customer_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_customer_id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;

    BEGIN
        PERFORM public.archive_product(v_prod_archive_id);
        RAISE EXCEPTION 'Expected unauthorized error for non-admin archive_product.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Unauthorized:%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.restore_product(v_prod_archive_id);
        RAISE EXCEPTION 'Expected unauthorized error for non-admin restore_product.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Unauthorized:%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.get_product_deletion_eligibility(v_prod_unused_id);
        RAISE EXCEPTION 'Expected unauthorized error for non-admin get_product_deletion_eligibility.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Unauthorized:%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.get_products_deletion_eligibility(ARRAY[v_prod_unused_id]);
        RAISE EXCEPTION 'Expected unauthorized error for non-admin get_products_deletion_eligibility.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Unauthorized:%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.delete_product_permanently(v_prod_unused_id);
        RAISE EXCEPTION 'Expected unauthorized error for non-admin delete_product_permanently.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Unauthorized:%' THEN RAISE; END IF;
    END;

    RESET ROLE;

    -- 2D. Switch to Admin session
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;

    -- 2E. Active reservation blocks archiving
    BEGIN
        PERFORM public.archive_product(v_prod_res_id);
        RAISE EXCEPTION 'Expected active reservation to block archiving.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE '%unresolved active inventory reservations%' THEN RAISE; END IF;
    END;

    -- Release reservation -> archiving now succeeds
    RESET ROLE;
    UPDATE public.inventory_reservations SET status = 'released' WHERE id = v_res_id;
    SET LOCAL ROLE authenticated;

    v_res := public.archive_product(v_prod_res_id);
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Expected archive_product to succeed after reservation released.';
    END IF;

    -- 2F. Archive product with stock, variants, images, costs, tiers, orders
    v_res := public.archive_product(v_prod_archive_id);
    IF (v_res->>'is_active')::boolean IS NOT FALSE THEN
        RAISE EXCEPTION 'Archived product must have is_active = false.';
    END IF;

    -- Verify no artificial stock movements created
    SELECT COUNT(*) INTO v_count
    FROM public.inventory_movements
    WHERE variant_id IN (v_var_archive_1_id, v_var_archive_2_id);
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'Archiving must not create artificial stock movements. Found % movements.', v_count;
    END IF;

    -- Verify variant IDs, SKUs, active flags, stock, cost, MRP/HSN/GST, wholesale settings & tiers, shipping measurements, images, category preserved after archiving
    SELECT sku, stock_quantity, category_id, is_active, archived_at
    INTO STRICT v_prod_rec
    FROM public.products
    WHERE id = v_prod_archive_id;
    IF v_prod_rec.sku IS DISTINCT FROM 'TEST-0021-ARCH-1'
       OR v_prod_rec.stock_quantity IS DISTINCT FROM 25
       OR v_prod_rec.category_id IS DISTINCT FROM v_category_id
       OR v_prod_rec.is_active IS NOT FALSE
       OR v_prod_rec.archived_at IS NULL THEN
        RAISE EXCEPTION 'Archived parent product state/category/stock/SKU mismatch: %', v_prod_rec;
    END IF;

    SELECT id, sku, stock_quantity, is_active, mrp, hsn_code, gst_rate,
           moq, quantity_increment, unit_of_sale, pieces_per_unit,
           weight_g, length_cm, width_cm, height_cm, is_fragile
    INTO STRICT v_var1_rec
    FROM public.product_variants
    WHERE id = v_var_archive_1_id;

    SELECT id, sku, stock_quantity, is_active,
           moq, quantity_increment, unit_of_sale, pieces_per_unit,
           weight_g, length_cm, width_cm, height_cm, is_fragile
    INTO STRICT v_var2_rec
    FROM public.product_variants
    WHERE id = v_var_archive_2_id;

    IF v_var1_rec.id IS DISTINCT FROM v_var_archive_1_id
       OR v_var1_rec.sku IS DISTINCT FROM 'TEST-0021-ARCH-V1'
       OR v_var1_rec.stock_quantity IS DISTINCT FROM 25
       OR v_var1_rec.is_active IS NOT TRUE
       OR v_var1_rec.mrp IS DISTINCT FROM 150.00
       OR v_var1_rec.hsn_code IS DISTINCT FROM '9503'
       OR v_var1_rec.gst_rate IS DISTINCT FROM 18.00
       OR v_var1_rec.moq IS DISTINCT FROM 6
       OR v_var1_rec.quantity_increment IS DISTINCT FROM 6
       OR v_var1_rec.unit_of_sale IS DISTINCT FROM 'pack'
       OR v_var1_rec.pieces_per_unit IS DISTINCT FROM 6
       OR v_var1_rec.weight_g IS DISTINCT FROM 250.5
       OR v_var1_rec.length_cm IS DISTINCT FROM 12.0
       OR v_var1_rec.width_cm IS DISTINCT FROM 8.5
       OR v_var1_rec.height_cm IS DISTINCT FROM 4.0
       OR v_var1_rec.is_fragile IS NOT TRUE THEN
        RAISE EXCEPTION 'Archiving failed to preserve Variant 1 attributes/stock/tax/wholesale/shipping.';
    END IF;

    IF v_var2_rec.id IS DISTINCT FROM v_var_archive_2_id
       OR v_var2_rec.sku IS DISTINCT FROM 'TEST-0021-ARCH-V2'
       OR v_var2_rec.stock_quantity IS DISTINCT FROM 0
       OR v_var2_rec.is_active IS NOT FALSE
       OR v_var2_rec.moq IS DISTINCT FROM 1
       OR v_var2_rec.quantity_increment IS DISTINCT FROM 1
       OR v_var2_rec.unit_of_sale IS DISTINCT FROM 'piece'
       OR v_var2_rec.pieces_per_unit IS DISTINCT FROM 1
       OR v_var2_rec.weight_g IS DISTINCT FROM 180.0
       OR v_var2_rec.length_cm IS DISTINCT FROM 10.0
       OR v_var2_rec.width_cm IS DISTINCT FROM 6.0
       OR v_var2_rec.height_cm IS DISTINCT FROM 3.0
       OR v_var2_rec.is_fragile IS NOT FALSE THEN
        RAISE EXCEPTION 'Archiving failed to preserve Variant 2 attributes/stock/wholesale/shipping.';
    END IF;

    SELECT cost_price INTO STRICT v_cost_price FROM public.product_variant_costs WHERE variant_id = v_var_archive_1_id;
    IF v_cost_price IS DISTINCT FROM 55.00 THEN
        RAISE EXCEPTION 'Archiving failed to preserve private cost_price. Found: %', v_cost_price;
    END IF;

    SELECT min_quantity, unit_price INTO STRICT v_tier_min_qty, v_tier_unit_price
    FROM public.product_variant_price_tiers WHERE variant_id = v_var_archive_1_id;
    IF v_tier_min_qty IS DISTINCT FROM 12 OR v_tier_unit_price IS DISTINCT FROM 90.00 THEN
        RAISE EXCEPTION 'Archiving failed to preserve bulk pricing tier.';
    END IF;

    SELECT url INTO STRICT v_image_url FROM public.product_images WHERE product_id = v_prod_archive_id;
    IF v_image_url IS DISTINCT FROM 'test-0021/arch-img.jpg' THEN
        RAISE EXCEPTION 'Archiving failed to preserve product image. Found: %', v_image_url;
    END IF;

    -- Verify cannot activate archived product via update_simple_product_and_variant_v4 or direct update
    BEGIN
        PERFORM public.update_simple_product_and_variant_v4(
            v_prod_res_id, v_var_res_id, 'Test Reservation Product', v_category_id, 'Desc',
            75.00, NULL, true, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
            NULL, false, 1, 1, 'piece', 1, NULL, NULL, NULL, NULL, NULL
        );
        RAISE EXCEPTION 'Expected update_simple_product_and_variant_v4 to reject activating an archived product.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE '%Archived products cannot be active%' THEN RAISE; END IF;
    END;

    RESET ROLE;
    BEGIN
        UPDATE public.products SET is_active = true WHERE id = v_prod_archive_id;
        RAISE EXCEPTION 'Expected constraint/trigger to block direct activation of archived product.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE '%Archived products cannot be active%' AND SQLSTATE <> '23514' THEN RAISE; END IF;
    END;

    -- Verify public anon RLS hides archived product, variants, images, price tiers
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claim.role', 'anon', true);
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}'::text, true);
    SET LOCAL ROLE anon;

    SELECT COUNT(*) INTO v_count FROM public.products WHERE id = v_prod_archive_id;
    IF v_count <> 0 THEN RAISE EXCEPTION 'Archived product must not be visible to anon.'; END IF;

    SELECT COUNT(*) INTO v_count FROM public.product_variants WHERE product_id = v_prod_archive_id;
    IF v_count <> 0 THEN RAISE EXCEPTION 'Archived product variants must not be visible to anon.'; END IF;

    SELECT COUNT(*) INTO v_count FROM public.product_images WHERE product_id = v_prod_archive_id;
    IF v_count <> 0 THEN RAISE EXCEPTION 'Archived product images must not be visible to anon.'; END IF;

    SELECT COUNT(*) INTO v_count FROM public.product_variant_price_tiers WHERE variant_id = v_var_archive_1_id;
    IF v_count <> 0 THEN RAISE EXCEPTION 'Archived product price tiers must not be visible to anon.'; END IF;

    RESET ROLE;

    -- 2G. Restore product: clears archived_at, keeps products.is_active = false, preserves variant active flags
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;

    v_res := public.restore_product(v_prod_archive_id);
    IF (v_res->>'is_active')::boolean IS NOT FALSE OR (v_res->>'archived_at') IS NOT NULL THEN
        RAISE EXCEPTION 'Restored product must have archived_at = NULL and is_active = false.';
    END IF;

    -- Verify restore preserves stock, variant IDs & SKUs, cost/MRP/HSN/GST, wholesale settings & tiers, shipping measurements, images, and category
    SELECT sku, stock_quantity, category_id, is_active, archived_at
    INTO STRICT v_prod_rec
    FROM public.products
    WHERE id = v_prod_archive_id;
    IF v_prod_rec.sku IS DISTINCT FROM 'TEST-0021-ARCH-1'
       OR v_prod_rec.stock_quantity IS DISTINCT FROM 25
       OR v_prod_rec.category_id IS DISTINCT FROM v_category_id
       OR v_prod_rec.is_active IS NOT FALSE
       OR v_prod_rec.archived_at IS NOT NULL THEN
        RAISE EXCEPTION 'Restored parent product state/category/stock/SKU mismatch: %', v_prod_rec;
    END IF;

    SELECT id, sku, stock_quantity, is_active, mrp, hsn_code, gst_rate,
           moq, quantity_increment, unit_of_sale, pieces_per_unit,
           weight_g, length_cm, width_cm, height_cm, is_fragile
    INTO STRICT v_var1_rec
    FROM public.product_variants
    WHERE id = v_var_archive_1_id;

    SELECT id, sku, stock_quantity, is_active,
           moq, quantity_increment, unit_of_sale, pieces_per_unit,
           weight_g, length_cm, width_cm, height_cm, is_fragile
    INTO STRICT v_var2_rec
    FROM public.product_variants
    WHERE id = v_var_archive_2_id;

    v_var1_active := v_var1_rec.is_active;
    v_var2_active := v_var2_rec.is_active;
    IF v_var1_active IS NOT TRUE OR v_var2_active IS NOT FALSE THEN
        RAISE EXCEPTION 'Restoring must preserve per-variant active flags and never auto-activate inactive variants.';
    END IF;

    IF v_var1_rec.id IS DISTINCT FROM v_var_archive_1_id
       OR v_var1_rec.sku IS DISTINCT FROM 'TEST-0021-ARCH-V1'
       OR v_var1_rec.stock_quantity IS DISTINCT FROM 25
       OR v_var1_rec.mrp IS DISTINCT FROM 150.00
       OR v_var1_rec.hsn_code IS DISTINCT FROM '9503'
       OR v_var1_rec.gst_rate IS DISTINCT FROM 18.00
       OR v_var1_rec.moq IS DISTINCT FROM 6
       OR v_var1_rec.quantity_increment IS DISTINCT FROM 6
       OR v_var1_rec.unit_of_sale IS DISTINCT FROM 'pack'
       OR v_var1_rec.pieces_per_unit IS DISTINCT FROM 6
       OR v_var1_rec.weight_g IS DISTINCT FROM 250.5
       OR v_var1_rec.length_cm IS DISTINCT FROM 12.0
       OR v_var1_rec.width_cm IS DISTINCT FROM 8.5
       OR v_var1_rec.height_cm IS DISTINCT FROM 4.0
       OR v_var1_rec.is_fragile IS NOT TRUE THEN
        RAISE EXCEPTION 'Restoring failed to preserve Variant 1 stock/SKU/tax/wholesale/shipping.';
    END IF;

    IF v_var2_rec.id IS DISTINCT FROM v_var_archive_2_id
       OR v_var2_rec.sku IS DISTINCT FROM 'TEST-0021-ARCH-V2'
       OR v_var2_rec.stock_quantity IS DISTINCT FROM 0
       OR v_var2_rec.moq IS DISTINCT FROM 1
       OR v_var2_rec.quantity_increment IS DISTINCT FROM 1
       OR v_var2_rec.unit_of_sale IS DISTINCT FROM 'piece'
       OR v_var2_rec.pieces_per_unit IS DISTINCT FROM 1
       OR v_var2_rec.weight_g IS DISTINCT FROM 180.0
       OR v_var2_rec.length_cm IS DISTINCT FROM 10.0
       OR v_var2_rec.width_cm IS DISTINCT FROM 6.0
       OR v_var2_rec.height_cm IS DISTINCT FROM 3.0
       OR v_var2_rec.is_fragile IS NOT FALSE THEN
        RAISE EXCEPTION 'Restoring failed to preserve Variant 2 stock/SKU/wholesale/shipping.';
    END IF;

    SELECT cost_price INTO STRICT v_cost_price FROM public.product_variant_costs WHERE variant_id = v_var_archive_1_id;
    IF v_cost_price IS DISTINCT FROM 55.00 THEN
        RAISE EXCEPTION 'Restoring failed to preserve private cost_price. Found: %', v_cost_price;
    END IF;

    SELECT min_quantity, unit_price INTO STRICT v_tier_min_qty, v_tier_unit_price
    FROM public.product_variant_price_tiers WHERE variant_id = v_var_archive_1_id;
    IF v_tier_min_qty IS DISTINCT FROM 12 OR v_tier_unit_price IS DISTINCT FROM 90.00 THEN
        RAISE EXCEPTION 'Restoring failed to preserve bulk pricing tier.';
    END IF;

    SELECT url INTO STRICT v_image_url FROM public.product_images WHERE product_id = v_prod_archive_id;
    IF v_image_url IS DISTINCT FROM 'test-0021/arch-img.jpg' THEN
        RAISE EXCEPTION 'Restoring failed to preserve product image. Found: %', v_image_url;
    END IF;

    -- 2H. Deletion eligibility checks & prohibitions
    v_elig := public.get_product_deletion_eligibility(v_prod_archive_id);
    IF (v_elig->>'eligible')::boolean IS NOT FALSE
       OR (v_elig->>'has_stock')::boolean IS NOT TRUE
       OR (v_elig->>'has_inventory_movements')::boolean IS NOT TRUE
       OR (v_elig->>'has_order_history')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Expected archive fixture to be ineligible due to stock, movements, and orders: %', v_elig;
    END IF;

    v_elig := public.get_product_deletion_eligibility(v_prod_zero_mov_id);
    IF (v_elig->>'eligible')::boolean IS NOT FALSE OR (v_elig->>'has_inventory_movements')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Expected 0-qty opening_stock movement to block deletion: %', v_elig;
    END IF;

    v_elig := public.get_product_deletion_eligibility(v_prod_res_id);
    IF (v_elig->>'eligible')::boolean IS NOT FALSE OR (v_elig->>'has_inventory_reservations')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Expected reservation history to block deletion: %', v_elig;
    END IF;

    -- Independent check: zero-stock product with released reservation history only (no movements, no orders)
    v_elig := public.get_product_deletion_eligibility(v_prod_zero_res_id);
    IF (v_elig->>'eligible')::boolean IS NOT FALSE
       OR (v_elig->>'has_stock')::boolean IS NOT FALSE
       OR (v_elig->>'has_inventory_movements')::boolean IS NOT FALSE
       OR (v_elig->>'has_order_history')::boolean IS NOT FALSE
       OR (v_elig->>'has_inventory_reservations')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Expected zero-stock product with released reservation history to be blocked solely by reservations: %', v_elig;
    END IF;

    v_elig := public.get_product_deletion_eligibility(v_prod_order_snap_id);
    IF (v_elig->>'eligible')::boolean IS NOT FALSE OR (v_elig->>'has_order_history')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Expected legacy order SKU snapshot to block deletion: %', v_elig;
    END IF;

    -- Confirm RPC rejects permanent delete for ineligible products
    BEGIN
        PERFORM public.delete_product_permanently(v_prod_zero_mov_id);
        RAISE EXCEPTION 'Expected delete_product_permanently to block product with 0-qty opening stock movement.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Permanent deletion prohibited:%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.delete_product_permanently(v_prod_res_id);
        RAISE EXCEPTION 'Expected delete_product_permanently to block product with reservation history.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Permanent deletion prohibited:%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.delete_product_permanently(v_prod_zero_res_id);
        RAISE EXCEPTION 'Expected delete_product_permanently to block zero-stock product with released reservation history.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Permanent deletion prohibited:%Inventory reservation history exists.%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.delete_product_permanently(v_prod_order_snap_id);
        RAISE EXCEPTION 'Expected delete_product_permanently to block product with legacy order SKU snapshot.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Permanent deletion prohibited:%' THEN RAISE; END IF;
    END;

    -- Batch eligibility check
    v_batch := public.get_products_deletion_eligibility(ARRAY[v_prod_unused_id, v_prod_zero_mov_id]);
    IF jsonb_array_length(v_batch) <> 2 THEN
        RAISE EXCEPTION 'Expected 2 batch eligibility items, got %', v_batch;
    END IF;

    -- 2I. Successful permanent deletion + shared image preservation
    v_elig := public.get_product_deletion_eligibility(v_prod_unused_id);
    IF (v_elig->>'eligible')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Expected unused product to be eligible for permanent deletion: %', v_elig;
    END IF;

    v_res := public.delete_product_permanently(v_prod_unused_id);
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Expected delete_product_permanently to succeed: %', v_res;
    END IF;

    IF (v_res->'orphan_image_paths') <> '["test-0021/unique-unused.jpg"]'::jsonb THEN
        RAISE EXCEPTION 'Expected only unique orphan image path, excluding shared image. Got: %', v_res->'orphan_image_paths';
    END IF;

    RESET ROLE;

    -- Verify unused product deleted, shared product & shared image still exist, SKU counters untouched
    IF EXISTS (SELECT 1 FROM public.products WHERE id = v_prod_unused_id) THEN
        RAISE EXCEPTION 'Unused product should be deleted.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.product_images WHERE product_id = v_prod_shared_img_id AND url = 'test-0021/shared.jpg') THEN
        RAISE EXCEPTION 'Shared product image row must remain intact.';
    END IF;

    SELECT COALESCE(jsonb_object_agg(period, last_value), '{}'::jsonb)
    INTO v_counter_after
    FROM public.product_sku_counters;
    IF v_counter_before IS DISTINCT FROM v_counter_after THEN
        RAISE EXCEPTION 'SKU counters must remain untouched. Before: %, After: %', v_counter_before, v_counter_after;
    END IF;

    RAISE NOTICE 'Phase 13C.4 integration test passed all assertions.';
END
$$;

ROLLBACK;
