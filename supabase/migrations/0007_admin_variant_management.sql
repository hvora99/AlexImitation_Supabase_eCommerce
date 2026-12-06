BEGIN;

-- ============================================================
-- 1. PRE-FLIGHT CHECKS
-- ============================================================
DO $$
DECLARE
    v_invalid_count INTEGER;
    v_drift_count INTEGER;
    v_missing_opening INTEGER;
BEGIN
    IF to_regprocedure('public.is_admin(uuid)') IS NULL THEN
        RAISE EXCEPTION 'Required function public.is_admin(uuid) is missing.';
    END IF;
    IF to_regprocedure('public.generate_next_sku()') IS NULL THEN
        RAISE EXCEPTION 'Required function public.generate_next_sku() is missing.';
    END IF;

    -- Check missing or multiple default variants
    SELECT COUNT(*) INTO v_invalid_count
    FROM public.products p
    LEFT JOIN public.product_variants v ON p.id = v.product_id AND v.is_default = true
    GROUP BY p.id
    HAVING COUNT(v.id) <> 1
    LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'Pre-flight check failed: Some products do not have exactly one default variant.';
    END IF;

    -- Check drift between product and default variant
    SELECT COUNT(*) INTO v_drift_count
    FROM public.products p
    JOIN public.product_variants v ON p.id = v.product_id AND v.is_default = true
    WHERE p.sku IS DISTINCT FROM v.sku
       OR p.price IS DISTINCT FROM v.price
       OR p.compare_at_price IS DISTINCT FROM v.compare_at_price
       OR p.stock_quantity IS DISTINCT FROM v.stock_quantity;
    IF v_drift_count > 0 THEN
        RAISE EXCEPTION 'Pre-flight check failed: Legacy/default variant data drift detected.';
    END IF;

    -- Check missing opening-stock
    SELECT COUNT(*) INTO v_missing_opening
    FROM public.product_variants v
    WHERE NOT EXISTS (
        SELECT 1 FROM public.inventory_movements m
        WHERE m.variant_id = v.id AND m.movement_type = 'opening_stock'
    );
    IF v_missing_opening > 0 THEN
        RAISE EXCEPTION 'Pre-flight check failed: Missing opening-stock entries for some variants.';
    END IF;

    -- Signed movements must reconcile to the physical stock at cutover.
    IF EXISTS (
        SELECT 1
        FROM public.product_variants v
        LEFT JOIN public.inventory_movements m ON m.variant_id = v.id
        GROUP BY v.id, v.stock_quantity
        HAVING COALESCE(SUM(m.quantity), 0) <> v.stock_quantity
    ) THEN
        RAISE EXCEPTION 'Pre-flight check failed: Inventory ledger totals do not match physical stock.';
    END IF;
END
$$;

-- ============================================================
-- 2. PRIVILEGE-BASED STOCK-WRITE PROTECTION
-- ============================================================
-- Prevent direct application-layer modifications to force routing via RPCs
REVOKE ALL ON TABLE public.products FROM PUBLIC, authenticated, anon;
REVOKE ALL ON TABLE public.product_variants FROM PUBLIC, authenticated, anon;
GRANT SELECT ON TABLE public.products, public.product_variants TO anon, authenticated;

-- Note: The service_role (used for critical backend operations)
-- and postgres owner retain their full privileges.
-- product_images table is unaffected and retains image management permissions.

-- ============================================================
-- 3. REVISE EXISTING RPC (from 0006)
-- ============================================================
CREATE OR REPLACE FUNCTION public.adjust_admin_stock(
    variant_id UUID,
    quantity_change INTEGER,
    reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_current_stock INTEGER;
    v_new_stock INTEGER;
    v_reserved_stock BIGINT;
    v_is_active BOOLEAN;
    v_is_default BOOLEAN;
    v_movement_type TEXT;
    v_movement_id UUID;
BEGIN
    -- 1. Identity & Permissions (NULL-safe authorization)
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can adjust stock manually.';
    END IF;

    -- 2. Input Validation
    IF adjust_admin_stock.variant_id IS NULL THEN
        RAISE EXCEPTION 'Invalid adjustment: Variant ID is required.';
    END IF;

    IF adjust_admin_stock.quantity_change IS NULL OR adjust_admin_stock.quantity_change = 0 THEN
        RAISE EXCEPTION 'Invalid adjustment: Quantity change must be non-zero.';
    END IF;

    IF trim(COALESCE(adjust_admin_stock.reason, '')) = '' THEN
        RAISE EXCEPTION 'Invalid adjustment: A reason must be provided.';
    END IF;

    -- 3. Lock Variant Row
    SELECT stock_quantity, is_active, is_default
    INTO v_current_stock, v_is_active, v_is_default
    FROM public.product_variants
    WHERE id = adjust_admin_stock.variant_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Variant not found: %', adjust_admin_stock.variant_id;
    END IF;

    IF NOT v_is_active THEN
        RAISE EXCEPTION 'Cannot adjust stock for an inactive variant.';
    END IF;

    -- 4. Calculate New Stock
    v_new_stock := v_current_stock + adjust_admin_stock.quantity_change;

    IF v_new_stock < 0 THEN
        RAISE EXCEPTION 'Invalid adjustment: Resulting stock cannot be negative. Current: %, Change: %', v_current_stock, adjust_admin_stock.quantity_change;
    END IF;

    -- Inventory Integrity: Ensure stock isn't reduced below active unexpired reservations
    SELECT COALESCE(SUM(quantity), 0)
    INTO v_reserved_stock
    FROM public.inventory_reservations
    WHERE variant_id = adjust_admin_stock.variant_id
      AND status = 'active'
      AND expires_at > NOW();

    IF v_new_stock < v_reserved_stock THEN
        RAISE EXCEPTION 'Invalid adjustment: Cannot reduce stock below active reservations (%).', v_reserved_stock;
    END IF;

    -- 5. Determine Movement Type
    IF adjust_admin_stock.quantity_change > 0 THEN
        v_movement_type := 'adjustment_in';
    ELSE
        v_movement_type := 'adjustment_out';
    END IF;

    -- 6. Update Stock Atomically
    UPDATE public.product_variants
    SET stock_quantity = v_new_stock,
        updated_at = NOW()
    WHERE id = adjust_admin_stock.variant_id;

    -- Legacy backward compatibility sync (only for default variant)
    IF v_is_default THEN
        UPDATE public.products
        SET stock_quantity = v_new_stock,
            updated_at = NOW()
        WHERE id = (SELECT product_id FROM public.product_variants WHERE id = adjust_admin_stock.variant_id);
    END IF;

    -- 7. Insert Ledger Entry
    INSERT INTO public.inventory_movements (
        variant_id,
        movement_type,
        quantity,
        quantity_before,
        quantity_after,
        reference_type,
        notes,
        created_by
    ) VALUES (
        adjust_admin_stock.variant_id,
        v_movement_type,
        adjust_admin_stock.quantity_change,
        v_current_stock,
        v_new_stock,
        'manual_adjustment',
        adjust_admin_stock.reason,
        v_user_id
    ) RETURNING id INTO v_movement_id;

    -- 8. Return Success JSONB
    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'variant_id', adjust_admin_stock.variant_id,
        'movement_id', v_movement_id,
        'quantity_before', v_current_stock,
        'quantity_after', v_new_stock,
        'quantity_change', adjust_admin_stock.quantity_change
    );
END;
$$;

REVOKE ALL ON FUNCTION public.adjust_admin_stock(UUID, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_admin_stock(UUID, INTEGER, TEXT) TO authenticated;

-- ============================================================
-- 4. NEW RPC: CREATE SIMPLE PRODUCT WITH VARIANT
-- ============================================================
CREATE OR REPLACE FUNCTION public.create_simple_product_with_variant(
    p_name TEXT,
    p_slug TEXT,
    p_category_id UUID,
    p_description TEXT,
    p_price NUMERIC,
    p_compare_at_price NUMERIC,
    p_stock_quantity INTEGER,
    p_is_active BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_sku TEXT;
    v_product_id UUID;
    v_variant_id UUID;
    v_movement_id UUID;
BEGIN
    -- Identity & Permissions (NULL-safe)
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can create products.';
    END IF;

    IF create_simple_product_with_variant.p_stock_quantity IS NULL OR create_simple_product_with_variant.p_stock_quantity < 0 THEN
        RAISE EXCEPTION 'Stock quantity cannot be negative.';
    END IF;

    v_sku := public.generate_next_sku();

    INSERT INTO public.products (
        name, slug, category_id, description, price, compare_at_price, stock_quantity, is_active, sku
    ) VALUES (
        create_simple_product_with_variant.p_name,
        create_simple_product_with_variant.p_slug,
        create_simple_product_with_variant.p_category_id,
        create_simple_product_with_variant.p_description,
        create_simple_product_with_variant.p_price,
        create_simple_product_with_variant.p_compare_at_price,
        create_simple_product_with_variant.p_stock_quantity,
        create_simple_product_with_variant.p_is_active,
        v_sku
    ) RETURNING id INTO v_product_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, compare_at_price, stock_quantity, is_default, is_active
    ) VALUES (
        v_product_id,
        v_sku,
        create_simple_product_with_variant.p_price,
        create_simple_product_with_variant.p_compare_at_price,
        create_simple_product_with_variant.p_stock_quantity,
        true,
        create_simple_product_with_variant.p_is_active
    ) RETURNING id INTO v_variant_id;

    INSERT INTO public.inventory_movements (
        variant_id, movement_type, quantity, quantity_before, quantity_after, notes, created_by
    ) VALUES (
        v_variant_id, 'opening_stock', create_simple_product_with_variant.p_stock_quantity, 0, create_simple_product_with_variant.p_stock_quantity, 'Initial stock for new product', v_user_id
    ) RETURNING id INTO v_movement_id;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'product_id', v_product_id,
        'variant_id', v_variant_id,
        'sku', v_sku
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_simple_product_with_variant(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_simple_product_with_variant(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN) TO authenticated;

-- ============================================================
-- 5. NEW RPC: UPDATE SIMPLE PRODUCT AND VARIANT (ATOMIC)
-- ============================================================
CREATE OR REPLACE FUNCTION public.update_simple_product_and_variant(
    p_product_id UUID,
    p_variant_id UUID,
    p_name TEXT,
    p_slug TEXT,
    p_category_id UUID,
    p_description TEXT,
    p_price NUMERIC,
    p_compare_at_price NUMERIC,
    p_is_active BOOLEAN,
    p_expected_stock INTEGER,
    p_target_stock INTEGER,
    p_stock_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_variant_record RECORD;
    v_variant_count INTEGER;
    v_diff INTEGER;
    v_movement_type TEXT;
    v_reserved_stock BIGINT;
BEGIN
    -- 1. Identity (NULL-safe)
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can update products.';
    END IF;

    -- 2. Verify Product Exists
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = update_simple_product_and_variant.p_product_id) THEN
        RAISE EXCEPTION 'Product not found: %', update_simple_product_and_variant.p_product_id;
    END IF;

    -- 3. Verify Variant and Multi-Variant Rules
    SELECT COUNT(*) INTO v_variant_count FROM public.product_variants WHERE product_id = update_simple_product_and_variant.p_product_id;
    IF v_variant_count > 1 THEN
        RAISE EXCEPTION 'Multi-variant products cannot be edited via the simple product flow.';
    END IF;

    -- 4. Lock Variant Row and Fetch Details
    SELECT id, product_id, is_default, stock_quantity, is_active
    INTO v_variant_record
    FROM public.product_variants
    WHERE id = update_simple_product_and_variant.p_variant_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Variant not found: %', update_simple_product_and_variant.p_variant_id;
    END IF;

    IF v_variant_record.product_id <> update_simple_product_and_variant.p_product_id THEN
        RAISE EXCEPTION 'Variant does not belong to the specified product.';
    END IF;

    IF NOT v_variant_record.is_default THEN
        RAISE EXCEPTION 'Target variant is not the default variant.';
    END IF;

    -- 5. Stock Update Logic (if targeted)
    IF (update_simple_product_and_variant.p_expected_stock IS NULL) <>
       (update_simple_product_and_variant.p_target_stock IS NULL) THEN
        RAISE EXCEPTION 'Expected stock and target stock must be supplied together.';
    END IF;

    IF update_simple_product_and_variant.p_expected_stock IS NOT NULL AND update_simple_product_and_variant.p_target_stock IS NOT NULL THEN
        IF update_simple_product_and_variant.p_target_stock < 0 OR update_simple_product_and_variant.p_expected_stock < 0 THEN
            RAISE EXCEPTION 'Stock quantities cannot be negative.';
        END IF;
        IF v_variant_record.stock_quantity <> update_simple_product_and_variant.p_expected_stock THEN
            RAISE EXCEPTION 'Stale stock edit: The physical stock changed since you opened this page. Please refresh and try again.';
        END IF;

        v_diff := update_simple_product_and_variant.p_target_stock - v_variant_record.stock_quantity;

        IF v_diff <> 0 THEN
            IF trim(COALESCE(update_simple_product_and_variant.p_stock_reason, '')) = '' THEN
                RAISE EXCEPTION 'A reason must be provided when adjusting stock.';
            END IF;

            -- Inventory Integrity: Cannot reduce below active unexpired reservations
            SELECT COALESCE(SUM(quantity), 0) INTO v_reserved_stock
            FROM public.inventory_reservations
            WHERE variant_id = update_simple_product_and_variant.p_variant_id
              AND status = 'active'
              AND expires_at > NOW();

            IF update_simple_product_and_variant.p_target_stock < v_reserved_stock THEN
                RAISE EXCEPTION 'Cannot reduce stock below active reservations (%).', v_reserved_stock;
            END IF;

            -- Reject inactive variant stock adjustments unless being activated
            IF NOT v_variant_record.is_active AND NOT update_simple_product_and_variant.p_is_active THEN
                 RAISE EXCEPTION 'Cannot adjust stock for an inactive variant.';
            END IF;

            IF v_diff > 0 THEN
                v_movement_type := 'adjustment_in';
            ELSE
                v_movement_type := 'adjustment_out';
            END IF;

            -- Insert ledger
            INSERT INTO public.inventory_movements (
                variant_id, movement_type, quantity, quantity_before, quantity_after, reference_type, notes, created_by
            ) VALUES (
                update_simple_product_and_variant.p_variant_id, v_movement_type, v_diff, v_variant_record.stock_quantity, update_simple_product_and_variant.p_target_stock, 'manual_adjustment', update_simple_product_and_variant.p_stock_reason, v_user_id
            );

            -- Update variant stock
            UPDATE public.product_variants
            SET stock_quantity = update_simple_product_and_variant.p_target_stock
            WHERE id = update_simple_product_and_variant.p_variant_id;

        END IF;
    END IF;

    -- 6. Update Product Metadata
    UPDATE public.products
    SET name = update_simple_product_and_variant.p_name,
        slug = update_simple_product_and_variant.p_slug,
        category_id = update_simple_product_and_variant.p_category_id,
        description = update_simple_product_and_variant.p_description,
        price = update_simple_product_and_variant.p_price,
        compare_at_price = update_simple_product_and_variant.p_compare_at_price,
        is_active = update_simple_product_and_variant.p_is_active,
        stock_quantity = (SELECT v.stock_quantity FROM public.product_variants v WHERE v.id = update_simple_product_and_variant.p_variant_id),
        updated_at = NOW()
    WHERE id = update_simple_product_and_variant.p_product_id;

    -- 7. Update Variant Metadata
    UPDATE public.product_variants
    SET price = update_simple_product_and_variant.p_price,
        compare_at_price = update_simple_product_and_variant.p_compare_at_price,
        is_active = update_simple_product_and_variant.p_is_active,
        updated_at = NOW()
    WHERE id = update_simple_product_and_variant.p_variant_id;

    RETURN pg_catalog.jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.update_simple_product_and_variant(UUID, UUID, TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_simple_product_and_variant(UUID, UUID, TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT) TO authenticated;

COMMIT;
