BEGIN;
--- 0021_product_archiving_and_safe_deletion.sql
-- ============================================================
-- 1. PRE-FLIGHT CHECKS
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

-- ============================================================
-- 2. SCHEMA EXTENSION FOR ARCHIVING
-- ============================================================

ALTER TABLE public.products
    ADD COLUMN archived_at TIMESTAMPTZ,
    ADD CONSTRAINT products_archived_not_active_check CHECK (
        archived_at IS NULL OR is_active = false
    );

CREATE INDEX idx_products_archived_at ON public.products (archived_at);

-- Prevent normal edit flows (V1-V4 RPCs or direct updates) from accidentally
-- activating a product while it remains archived.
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

-- ============================================================
-- 3. RPC: archive_product
-- ============================================================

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

    -- Lock parent product first
    SELECT * INTO v_product
    FROM public.products
    WHERE id = p_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', p_product_id;
    END IF;

    -- Lock associated variants in deterministic ID order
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

    -- Reject archiving when unresolved active inventory reservations exist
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

-- ============================================================
-- 4. RPC: restore_product
-- ============================================================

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

    -- Lock parent product first
    SELECT * INTO v_product
    FROM public.products
    WHERE id = p_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', p_product_id;
    END IF;

    -- Lock associated variants in deterministic ID order
    PERFORM 1
    FROM public.product_variants
    WHERE product_id = p_product_id
    ORDER BY id
    FOR UPDATE;

    IF v_product.archived_at IS NULL THEN
        RAISE EXCEPTION 'Product is not archived.';
    END IF;

    v_now := pg_catalog.clock_timestamp();

    -- Restore as inactive without modifying variant active flags or stock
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

-- ============================================================
-- 5. RPC: get_product_deletion_eligibility
-- ============================================================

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

-- ============================================================
-- 6. RPC: get_products_deletion_eligibility (Batch helper)
-- ============================================================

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

-- ============================================================
-- 7. RPC: delete_product_permanently
-- ============================================================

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

    -- Lock parent product first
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

    -- Lock associated variants in deterministic ID order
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

    -- Re-evaluate all deletion eligibility constraints inside the locked transaction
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

    -- Collect trusted image paths from database records prior to cascade deletion
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT pi.url), ARRAY[]::TEXT[])
    INTO v_candidate_image_paths
    FROM public.product_images pi
    WHERE pi.product_id = p_product_id
      AND pi.url IS NOT NULL
      AND pg_catalog.btrim(pi.url) <> '';

    -- Delete parent product (cascades to product_variants, product_images,
    -- product_variant_price_tiers, and product_variant_costs; never touches
    -- protected historical tables or SKU counters).
    DELETE FROM public.products
    WHERE id = p_product_id;

    -- Only return image paths no longer referenced by any remaining product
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

COMMIT;
