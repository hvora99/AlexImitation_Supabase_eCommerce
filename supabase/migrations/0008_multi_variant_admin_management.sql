BEGIN;

-- Serialize the cutover against catalog writes. Existing products must be simple.
LOCK TABLE public.products, public.product_variants IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.products p
        LEFT JOIN public.product_variants v ON v.product_id = p.id
        GROUP BY p.id
        HAVING count(v.id) <> 1 OR count(v.id) FILTER (WHERE v.is_default) <> 1
    ) THEN
        RAISE EXCEPTION 'Migration 0008 expects exactly one default variant per existing product.';
    END IF;
END;
$$;

-- ============================================================
-- 1. ADD PRODUCT TYPE
-- ============================================================
ALTER TABLE public.products
ADD COLUMN product_type TEXT NOT NULL DEFAULT 'simple'
CHECK (product_type IN ('simple', 'variable'));

-- Unique constraint to prevent duplicate attributes for a variable product
CREATE UNIQUE INDEX idx_product_variants_unique_attributes
ON public.product_variants (product_id, attributes)
WHERE is_active = true;

-- ============================================================
-- 2. REVISE adjust_admin_stock FOR CONSISTENT LOCK ORDER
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
    v_product_id UUID;
    v_movement_type TEXT;
    v_movement_id UUID;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can adjust stock manually.';
    END IF;
    IF adjust_admin_stock.variant_id IS NULL THEN
        RAISE EXCEPTION 'Invalid adjustment: Variant ID is required.';
    END IF;
    IF adjust_admin_stock.quantity_change IS NULL OR adjust_admin_stock.quantity_change = 0 THEN
        RAISE EXCEPTION 'Invalid adjustment: Quantity change must be non-zero.';
    END IF;
    IF trim(COALESCE(adjust_admin_stock.reason, '')) = '' THEN
        RAISE EXCEPTION 'Invalid adjustment: A reason must be provided.';
    END IF;

    -- Look up product ID to establish lock order
    SELECT product_id INTO v_product_id FROM public.product_variants WHERE id = adjust_admin_stock.variant_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Variant not found: %', adjust_admin_stock.variant_id;
    END IF;

    -- Lock Product first
    PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product not found.'; END IF;

    -- Lock Variant Row
    SELECT stock_quanti
    ty, is_active, is_default
    INTO v_current_stock, v_is_active, v_is_default
    FROM public.product_variants
    WHERE id = adjust_admin_stock.variant_id AND product_id = v_product_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Variant not found.'; END IF;

    IF NOT v_is_active THEN
        RAISE EXCEPTION 'Cannot adjust stock for an inactive variant.';
    END IF;

    v_new_stock := v_current_stock + adjust_admin_stock.quantity_change;
    IF v_new_stock < 0 THEN
        RAISE EXCEPTION 'Invalid adjustment: Resulting stock cannot be negative. Current: %, Change: %', v_current_stock, adjust_admin_stock.quantity_change;
    END IF;

    SELECT COALESCE(SUM(quantity), 0) INTO v_reserved_stock
    FROM public.inventory_reservations
    WHERE variant_id = adjust_admin_stock.variant_id
      AND status = 'active'
      AND expires_at > NOW();

    IF v_new_stock < v_reserved_stock THEN
        RAISE EXCEPTION 'Invalid adjustment: Cannot reduce stock below active reservations (%).', v_reserved_stock;
    END IF;

    IF adjust_admin_stock.quantity_change > 0 THEN
        v_movement_type := 'adjustment_in';
    ELSE
        v_movement_type := 'adjustment_out';
    END IF;

    UPDATE public.product_variants
    SET stock_quantity = v_new_stock,
        updated_at = NOW()
    WHERE id = adjust_admin_stock.variant_id;

    IF v_is_default THEN
        UPDATE public.products
        SET stock_quantity = v_new_stock,
            updated_at = NOW()
        WHERE id = v_product_id;
    END IF;

    INSERT INTO public.inventory_movements (
        variant_id, movement_type, quantity, quantity_before, quantity_after, reference_type, notes, created_by
    ) VALUES (
        adjust_admin_stock.variant_id, v_movement_type, adjust_admin_stock.quantity_change, v_current_stock, v_new_stock, 'manual_adjustment', adjust_admin_stock.reason, v_user_id
    ) RETURNING id INTO v_movement_id;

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
-- 3. REVISE SIMPLE PRODUCT CREATION AND UPDATE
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
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can create products.';
    END IF;
    IF create_simple_product_with_variant.p_stock_quantity IS NULL OR create_simple_product_with_variant.p_stock_quantity < 0 THEN
        RAISE EXCEPTION 'Stock quantity cannot be negative.';
    END IF;

    IF p_is_active IS NULL OR p_price IS NULL OR p_price < 0
       OR p_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_price <> pg_catalog.round(p_price, 2)
       OR (p_compare_at_price IS NOT NULL AND (p_compare_at_price < 0 OR p_compare_at_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_compare_at_price <> pg_catalog.round(p_compare_at_price, 2))) THEN
        RAISE EXCEPTION 'Invalid price or product status.';
    END IF;
    v_sku := public.generate_next_sku();

    INSERT INTO public.products (
        name, slug, category_id, description, price, compare_at_price, stock_quantity, is_active, sku, product_type
    ) VALUES (
        create_simple_product_with_variant.p_name,
        create_simple_product_with_variant.p_slug,
        create_simple_product_with_variant.p_category_id,
        create_simple_product_with_variant.p_description,
        create_simple_product_with_variant.p_price,
        create_simple_product_with_variant.p_compare_at_price,
        create_simple_product_with_variant.p_stock_quantity,
        create_simple_product_with_variant.p_is_active,
        v_sku,
        'simple'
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

    -- Every variant needs an opening balance, including zero-stock variants.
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
    v_diff INTEGER;
    v_movement_type TEXT;
    v_reserved_stock BIGINT;
    v_product_type TEXT;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can update products.';
    END IF;

    -- Lock Product Row
    SELECT product_type INTO v_product_type FROM public.products WHERE id = update_simple_product_and_variant.p_product_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', update_simple_product_and_variant.p_product_id;
    END IF;
    IF v_product_type = 'variable' THEN
        RAISE EXCEPTION 'Variable products cannot be edited via the simple product flow.';
    END IF;

    IF p_is_active IS NULL OR p_price IS NULL OR p_price < 0
       OR p_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_price <> pg_catalog.round(p_price, 2)
       OR (p_compare_at_price IS NOT NULL AND (p_compare_at_price < 0 OR p_compare_at_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_compare_at_price <> pg_catalog.round(p_compare_at_price, 2))) THEN
        RAISE EXCEPTION 'Invalid price or product status.';
    END IF;
    IF (SELECT count(*) FROM public.product_variants WHERE product_id = p_product_id) <> 1 THEN
        RAISE EXCEPTION 'Simple product must have exactly one variant.';
    END IF;
    -- Lock Variant Row
    SELECT id, product_id, is_default, stock_quantity, is_active
    INTO v_variant_record
    FROM public.product_variants
    WHERE id = update_simple_product_and_variant.p_variant_id
      AND product_id = update_simple_product_and_variant.p_product_id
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

    IF NOT p_is_active AND EXISTS (
        SELECT 1 FROM public.inventory_reservations r
        WHERE r.variant_id = p_variant_id AND r.status = 'active' AND r.expires_at > NOW()
    ) THEN
        RAISE EXCEPTION 'Cannot deactivate a product with active reservations.';
    END IF;

    IF (update_simple_product_and_variant.p_expected_stock IS NULL) <> (update_simple_product_and_variant.p_target_stock IS NULL) THEN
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

            SELECT COALESCE(SUM(quantity), 0) INTO v_reserved_stock
            FROM public.inventory_reservations
            WHERE variant_id = update_simple_product_and_variant.p_variant_id
              AND status = 'active'
              AND expires_at > NOW();

            IF update_simple_product_and_variant.p_target_stock < v_reserved_stock THEN
                RAISE EXCEPTION 'Cannot reduce stock below active reservations (%).', v_reserved_stock;
            END IF;

            IF NOT v_variant_record.is_active AND NOT update_simple_product_and_variant.p_is_active THEN
                 RAISE EXCEPTION 'Cannot adjust stock for an inactive variant.';
            END IF;

            IF v_diff > 0 THEN v_movement_type := 'adjustment_in'; ELSE v_movement_type := 'adjustment_out'; END IF;

            INSERT INTO public.inventory_movements (
                variant_id, movement_type, quantity, quantity_before, quantity_after, reference_type, notes, created_by
            ) VALUES (
                update_simple_product_and_variant.p_variant_id, v_movement_type, v_diff, v_variant_record.stock_quantity, update_simple_product_and_variant.p_target_stock, 'manual_adjustment', update_simple_product_and_variant.p_stock_reason, v_user_id
            );

            UPDATE public.product_variants
            SET stock_quantity = update_simple_product_and_variant.p_target_stock
            WHERE id = update_simple_product_and_variant.p_variant_id;
        END IF;
    END IF;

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

-- ============================================================
-- 4. NEW RPC: SAVE VARIABLE PRODUCT
-- ============================================================
CREATE OR REPLACE FUNCTION public.save_variable_product(
    p_product_id UUID,
    p_name TEXT,
    p_slug TEXT,
    p_category_id UUID,
    p_description TEXT,
    p_is_active BOOLEAN,
    p_variants JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_prod_id UUID;
    v_product_type TEXT;
    v_original_id UUID;
    v_variant JSONB;
    v_var_id UUID;
    v_seen_ids UUID[] := ARRAY[]::UUID[];
    v_default_count INTEGER := 0;
    v_existing_variant RECORD;
    v_omitted RECORD;
    v_current_stock INTEGER;
    v_target INTEGER;
    v_expected INTEGER;
    v_diff INTEGER;
    v_price NUMERIC;
    v_compare NUMERIC;
    v_reserved BIGINT;
    v_is_default BOOLEAN;
    v_is_active_var BOOLEAN;
    v_active_keys TEXT[];
    v_keys TEXT[];
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can update products.';
    END IF;
    IF p_is_active IS NULL THEN RAISE EXCEPTION 'Product status is required.'; END IF;
    IF pg_catalog.jsonb_typeof(p_variants) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Variants must be a JSON array.';
    END IF;
    IF pg_catalog.jsonb_array_length(p_variants) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'Provide between 1 and 100 variants.';
    END IF;

    -- All catalog write RPCs use parent first, then variants in UUID order.
    -- Future checkout/payment writers must use the same hierarchy across carts.
    IF p_product_id IS NOT NULL THEN
        v_prod_id := p_product_id;
        SELECT product_type INTO v_product_type
        FROM public.products WHERE id = v_prod_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Product not found: %', v_prod_id; END IF;
        PERFORM 1 FROM public.product_variants v
        WHERE v.product_id = v_prod_id ORDER BY v.id FOR UPDATE;
        IF v_product_type = 'simple' THEN
            IF (SELECT count(*) FROM public.product_variants v WHERE v.product_id = v_prod_id) <> 1 THEN
                RAISE EXCEPTION 'Simple product must have exactly one variant.';
            END IF;
            SELECT id INTO v_original_id FROM public.product_variants
            WHERE product_id = v_prod_id AND is_default;
            IF NOT FOUND THEN RAISE EXCEPTION 'Original default variant is missing.'; END IF;
        END IF;
    END IF;

    -- Validate the entire submitted set before any catalog or ledger writes.
    FOR v_variant IN SELECT value FROM pg_catalog.jsonb_array_elements(p_variants)
    LOOP
        IF pg_catalog.jsonb_typeof(v_variant) IS DISTINCT FROM 'object' THEN
            RAISE EXCEPTION 'Each variant must be an object.';
        END IF;
        IF pg_catalog.jsonb_typeof(v_variant->'attributes') IS DISTINCT FROM 'object'
           OR v_variant->'attributes' = '{}'::jsonb THEN
            RAISE EXCEPTION 'Variant attributes must be a nonempty object.';
        END IF;
        IF EXISTS (
            SELECT 1 FROM pg_catalog.jsonb_each(v_variant->'attributes') a
            WHERE a.key = '' OR a.key ~ '^[[:space:]]|[[:space:]]$'
               OR pg_catalog.jsonb_typeof(a.value) IS DISTINCT FROM 'string'
               OR (a.value #>> '{}') = ''
               OR (a.value #>> '{}') ~ '^[[:space:]]|[[:space:]]$'
        ) THEN RAISE EXCEPTION 'Attribute names and values must be trimmed, nonblank strings.'; END IF;
        IF pg_catalog.jsonb_typeof(v_variant->'is_default') IS DISTINCT FROM 'boolean'
           OR pg_catalog.jsonb_typeof(v_variant->'is_active') IS DISTINCT FROM 'boolean' THEN
            RAISE EXCEPTION 'Variant default and active flags must be booleans.';
        END IF;
        v_is_default := (v_variant->>'is_default')::BOOLEAN;
        v_is_active_var := (v_variant->>'is_active')::BOOLEAN;
        IF v_is_default THEN
            v_default_count := v_default_count + 1;
            IF p_is_active AND NOT v_is_active_var THEN
                RAISE EXCEPTION 'Default variant must be active if product is active.';
            END IF;
        END IF;
        IF v_is_active_var THEN
            SELECT array_agg(k ORDER BY k) INTO v_keys
            FROM pg_catalog.jsonb_object_keys(v_variant->'attributes') AS keys(k);
            IF v_active_keys IS NULL THEN v_active_keys := v_keys;
            ELSIF v_active_keys IS DISTINCT FROM v_keys THEN
                RAISE EXCEPTION 'All active variants must use the same attribute dimensions.';
            END IF;
        END IF;
        v_price := (v_variant->>'price')::NUMERIC;
        v_compare := (v_variant->>'compare_at_price')::NUMERIC;
        IF v_price IS NULL OR v_price < 0 OR v_price::text IN ('NaN', 'Infinity', '-Infinity')
           OR (v_compare IS NOT NULL AND (v_compare < 0 OR v_compare::text IN ('NaN', 'Infinity', '-Infinity'))) THEN
            RAISE EXCEPTION 'Invalid variant price.';
        END IF;
        v_var_id := NULLIF(v_variant->>'id', '')::UUID;
        v_target := (v_variant->>'target_stock')::INTEGER;
        v_expected := (v_variant->>'expected_stock')::INTEGER;
        IF v_target < 0 OR v_expected < 0 THEN RAISE EXCEPTION 'Stock cannot be negative.'; END IF;
        IF v_var_id IS NULL THEN
            IF v_target IS NULL THEN RAISE EXCEPTION 'New variants require an explicit opening stock quantity.'; END IF;
        ELSE
            IF p_product_id IS NULL THEN RAISE EXCEPTION 'New products cannot reference existing variants.'; END IF;
            IF v_var_id = ANY(v_seen_ids) THEN RAISE EXCEPTION 'Duplicate variant ID: %', v_var_id; END IF;
            v_seen_ids := pg_catalog.array_append(v_seen_ids, v_var_id);
            SELECT * INTO v_existing_variant FROM public.product_variants
            WHERE id = v_var_id AND product_id = v_prod_id;
            IF NOT FOUND THEN RAISE EXCEPTION 'Variant % does not belong to product %.', v_var_id, v_prod_id; END IF;
            IF (v_target IS NULL) <> (v_expected IS NULL) THEN
                RAISE EXCEPTION 'Expected and target stock must be supplied together.';
            END IF;
            IF v_expected IS NOT NULL AND v_expected <> v_existing_variant.stock_quantity THEN
                RAISE EXCEPTION 'Stale stock edit for variant %. Refresh and try again.', v_var_id;
            END IF;
            IF v_product_type = 'variable' AND v_existing_variant.attributes IS DISTINCT FROM v_variant->'attributes' THEN
                RAISE EXCEPTION 'Existing variant attributes cannot be reassigned. Preserve the variant or create a new combination.';
            END IF;
            SELECT COALESCE(sum(r.quantity), 0) INTO v_reserved FROM public.inventory_reservations r
            WHERE r.variant_id = v_var_id AND r.status = 'active' AND r.expires_at > NOW();
            IF v_reserved > 0 AND (NOT p_is_active OR NOT v_is_active_var OR v_existing_variant.attributes IS DISTINCT FROM v_variant->'attributes') THEN
                RAISE EXCEPTION 'Cannot deactivate or reassign a variant with active reservations.';
            END IF;
            IF v_product_type = 'simple' AND v_var_id = v_original_id THEN
                IF COALESCE(v_target, v_existing_variant.stock_quantity) <> v_existing_variant.stock_quantity THEN
                    RAISE EXCEPTION 'Preserve original stock during conversion. Adjust it separately if needed.';
                END IF;
                IF p_is_active AND v_existing_variant.stock_quantity > 0 AND NOT v_is_active_var THEN
                    RAISE EXCEPTION 'Keep the original stocked variant active during conversion.';
                END IF;
            END IF;
            IF v_target IS NOT NULL AND v_target <> v_existing_variant.stock_quantity THEN
                IF pg_catalog.btrim(COALESCE(v_variant->>'stock_reason', '')) = '' THEN
                    RAISE EXCEPTION 'A reason is required for stock adjustments.';
                END IF;
                IF NOT v_existing_variant.is_active AND NOT v_is_active_var THEN
                    RAISE EXCEPTION 'Cannot adjust stock for an inactive variant.';
                END IF;
                IF v_target < v_reserved THEN RAISE EXCEPTION 'Cannot reduce stock below active reservations.'; END IF;
            END IF;
        END IF;
    END LOOP;
    IF v_default_count <> 1 THEN RAISE EXCEPTION 'Exactly one default variant is required.'; END IF;
    IF EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(p_variants) j(value)
        WHERE (j.value->>'is_active')::BOOLEAN
        GROUP BY j.value->'attributes' HAVING count(*) > 1
    ) THEN RAISE EXCEPTION 'Duplicate active attribute combinations.'; END IF;
    IF p_product_id IS NOT NULL THEN
        IF v_product_type = 'simple' AND NOT (v_original_id = ANY(v_seen_ids)) THEN
            RAISE EXCEPTION 'Map the original variant to a combination before converting to variable.';
        END IF;
        FOR v_omitted IN SELECT id, stock_quantity FROM public.product_variants
            WHERE product_id = v_prod_id AND NOT (id = ANY(v_seen_ids))
        LOOP
            IF v_omitted.stock_quantity > 0 OR EXISTS (
                SELECT 1 FROM public.inventory_reservations r WHERE r.variant_id = v_omitted.id
                AND r.status = 'active' AND r.expires_at > NOW()
            ) THEN RAISE EXCEPTION 'Include stocked or reserved variant % in the editor; it cannot be omitted.', v_omitted.id; END IF;
        END LOOP;
    END IF;

    -- Writes are transactional. Temporarily clear flags to avoid partial-index
    -- conflicts when changing the default or reactivating another combination.
    IF p_product_id IS NULL THEN
        INSERT INTO public.products (name, slug, category_id, description, is_active, sku, product_type, price, stock_quantity)
        VALUES (p_name, p_slug, p_category_id, p_description, p_is_active, public.generate_next_sku(), 'variable', 0, 0)
        RETURNING id INTO v_prod_id;
    ELSE
        UPDATE public.products SET name = p_name, slug = p_slug, category_id = p_category_id,
            description = p_description, is_active = p_is_active, product_type = 'variable', updated_at = NOW()
        WHERE id = v_prod_id;
        UPDATE public.product_variants SET is_default = false, is_active = false WHERE product_id = v_prod_id;
    END IF;

    FOR v_variant IN SELECT value FROM pg_catalog.jsonb_array_elements(p_variants)
        ORDER BY NULLIF(value->>'id', '')::UUID NULLS LAST
    LOOP
        v_var_id := NULLIF(v_variant->>'id', '')::UUID;
        v_target := (v_variant->>'target_stock')::INTEGER;
        v_price := (v_variant->>'price')::NUMERIC;
        v_compare := (v_variant->>'compare_at_price')::NUMERIC;
        v_is_default := (v_variant->>'is_default')::BOOLEAN;
        v_is_active_var := (v_variant->>'is_active')::BOOLEAN;
        IF v_var_id IS NULL THEN
            INSERT INTO public.product_variants (product_id, sku, attributes, price, compare_at_price, stock_quantity, is_default, is_active)
            VALUES (v_prod_id, public.generate_next_sku(), v_variant->'attributes', v_price, v_compare, v_target, v_is_default, v_is_active_var)
            RETURNING id INTO v_var_id;
            INSERT INTO public.inventory_movements (variant_id, movement_type, quantity, quantity_before, quantity_after, notes, created_by)
            VALUES (v_var_id, 'opening_stock', v_target, 0, v_target, 'Initial stock for new variant', v_user_id);
        ELSE
            SELECT stock_quantity INTO v_current_stock FROM public.product_variants WHERE id = v_var_id AND product_id = v_prod_id;
            IF NOT FOUND THEN RAISE EXCEPTION 'Variant not found.'; END IF;
            v_target := COALESCE(v_target, v_current_stock);
            v_diff := v_target - v_current_stock;
            IF v_diff <> 0 THEN
                INSERT INTO public.inventory_movements (variant_id, movement_type, quantity, quantity_before, quantity_after, reference_type, notes, created_by)
                VALUES (v_var_id, CASE WHEN v_diff > 0 THEN 'adjustment_in' ELSE 'adjustment_out' END,
                    v_diff, v_current_stock, v_target, 'manual_adjustment', v_variant->>'stock_reason', v_user_id);
            END IF;
            UPDATE public.product_variants SET attributes = v_variant->'attributes', price = v_price,
                compare_at_price = v_compare, stock_quantity = v_target, is_default = v_is_default,
                is_active = v_is_active_var, updated_at = NOW()
            WHERE id = v_var_id AND product_id = v_prod_id;
        END IF;
    END LOOP;
    IF (SELECT count(*) FROM public.product_variants WHERE product_id = v_prod_id AND is_default) <> 1 THEN
        RAISE EXCEPTION 'Default variant integrity check failed.';
    END IF;
    UPDATE public.products p SET price = v.price, compare_at_price = v.compare_at_price,
        stock_quantity = v.stock_quantity, updated_at = NOW()
    FROM public.product_variants v WHERE p.id = v_prod_id AND v.product_id = p.id AND v.is_default;
    IF EXISTS (
        SELECT 1 FROM public.products p JOIN public.product_variants v ON v.product_id = p.id AND v.is_default
        WHERE p.id = v_prod_id AND (p.price IS DISTINCT FROM v.price OR p.compare_at_price IS DISTINCT FROM v.compare_at_price
            OR p.stock_quantity IS DISTINCT FROM v.stock_quantity)
    ) THEN RAISE EXCEPTION 'Default variant values exceed legacy parent column precision.'; END IF;
    RETURN pg_catalog.jsonb_build_object('success', true, 'product_id', v_prod_id);
END;
$$;

REVOKE ALL ON FUNCTION public.save_variable_product(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_variable_product(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, JSONB) TO authenticated;

COMMIT;
