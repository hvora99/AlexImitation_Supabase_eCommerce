BEGIN;

-- ============================================================
-- 1. SCHEMA EXTENSION
-- ============================================================

ALTER TABLE public.products
    ADD COLUMN brand TEXT,
    ADD COLUMN material TEXT,
    ADD COLUMN country_of_origin TEXT,
    ADD COLUMN manufacturer_info TEXT;

ALTER TABLE public.product_variants
    ADD COLUMN weight_g NUMERIC CHECK (weight_g IS NULL OR (weight_g > 0 AND weight_g::text NOT IN ('NaN', 'Infinity', '-Infinity'))),
    ADD COLUMN length_cm NUMERIC CHECK (length_cm IS NULL OR (length_cm > 0 AND length_cm::text NOT IN ('NaN', 'Infinity', '-Infinity'))),
    ADD COLUMN width_cm NUMERIC CHECK (width_cm IS NULL OR (width_cm > 0 AND width_cm::text NOT IN ('NaN', 'Infinity', '-Infinity'))),
    ADD COLUMN height_cm NUMERIC CHECK (height_cm IS NULL OR (height_cm > 0 AND height_cm::text NOT IN ('NaN', 'Infinity', '-Infinity'))),
    ADD COLUMN is_fragile BOOLEAN NOT NULL DEFAULT false,
    ADD CONSTRAINT product_variants_dimensions_check CHECK (
        (length_cm IS NULL AND width_cm IS NULL AND height_cm IS NULL) OR
        (length_cm IS NOT NULL AND width_cm IS NOT NULL AND height_cm IS NOT NULL)
    );

-- ============================================================
-- 2. NEW RPC: create_simple_product_with_variant_v2
-- ============================================================

CREATE OR REPLACE FUNCTION public.create_simple_product_with_variant_v2(
    p_name TEXT,
    p_slug TEXT,
    p_category_id UUID,
    p_description TEXT,
    p_price NUMERIC,
    p_compare_at_price NUMERIC,
    p_stock_quantity INTEGER,
    p_is_active BOOLEAN,
    p_brand TEXT,
    p_material TEXT,
    p_country_of_origin TEXT,
    p_manufacturer_info TEXT,
    p_weight_g NUMERIC,
    p_length_cm NUMERIC,
    p_width_cm NUMERIC,
    p_height_cm NUMERIC,
    p_is_fragile BOOLEAN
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
    IF p_stock_quantity IS NULL OR p_stock_quantity < 0 THEN
        RAISE EXCEPTION 'Stock quantity cannot be negative.';
    END IF;

    IF p_is_active IS NULL OR p_price IS NULL OR p_price < 0
       OR p_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_price <> pg_catalog.round(p_price, 2)
       OR (p_compare_at_price IS NOT NULL AND (p_compare_at_price < 0 OR p_compare_at_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_compare_at_price <> pg_catalog.round(p_compare_at_price, 2))) THEN
        RAISE EXCEPTION 'Invalid price or product status.';
    END IF;

    IF p_weight_g IS NOT NULL AND (p_weight_g <= 0 OR p_weight_g::text IN ('NaN', 'Infinity', '-Infinity')) THEN
        RAISE EXCEPTION 'Weight must be greater than 0 and finite.';
    END IF;
    IF p_length_cm IS NOT NULL AND (
        p_length_cm <= 0 OR p_length_cm::text IN ('NaN', 'Infinity', '-Infinity') OR
        p_width_cm <= 0 OR p_width_cm::text IN ('NaN', 'Infinity', '-Infinity') OR
        p_height_cm <= 0 OR p_height_cm::text IN ('NaN', 'Infinity', '-Infinity')
    ) THEN
        RAISE EXCEPTION 'Dimensions must be greater than 0 and finite.';
    END IF;
    IF (p_length_cm IS NULL AND (p_width_cm IS NOT NULL OR p_height_cm IS NOT NULL)) OR
       (p_width_cm IS NULL AND (p_length_cm IS NOT NULL OR p_height_cm IS NOT NULL)) OR
       (p_height_cm IS NULL AND (p_length_cm IS NOT NULL OR p_width_cm IS NOT NULL)) THEN
        RAISE EXCEPTION 'All three dimensions (length, width, height) must be provided together, or none at all.';
    END IF;

    v_sku := public.generate_next_sku();

    INSERT INTO public.products (
        name, slug, category_id, description, price, compare_at_price, stock_quantity, is_active, sku, product_type,
        brand, material, country_of_origin, manufacturer_info
    ) VALUES (
        p_name,
        p_slug,
        p_category_id,
        p_description,
        p_price,
        p_compare_at_price,
        p_stock_quantity,
        p_is_active,
        v_sku,
        'simple',
        p_brand,
        p_material,
        p_country_of_origin,
        p_manufacturer_info
    ) RETURNING id INTO v_product_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, compare_at_price, stock_quantity, is_default, is_active,
        weight_g, length_cm, width_cm, height_cm, is_fragile
    ) VALUES (
        v_product_id,
        v_sku,
        p_price,
        p_compare_at_price,
        p_stock_quantity,
        true,
        p_is_active,
        p_weight_g,
        p_length_cm,
        p_width_cm,
        p_height_cm,
        COALESCE(p_is_fragile, false)
    ) RETURNING id INTO v_variant_id;

    INSERT INTO public.inventory_movements (
        variant_id, movement_type, quantity, quantity_before, quantity_after, notes, created_by
    ) VALUES (
        v_variant_id, 'opening_stock', p_stock_quantity, 0, p_stock_quantity, 'Initial stock for new product', v_user_id
    ) RETURNING id INTO v_movement_id;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'product_id', v_product_id,
        'variant_id', v_variant_id,
        'sku', v_sku
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_simple_product_with_variant_v2(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_simple_product_with_variant_v2(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN) TO authenticated;


-- ============================================================
-- 3. NEW RPC: update_simple_product_and_variant_v2
-- ============================================================

CREATE OR REPLACE FUNCTION public.update_simple_product_and_variant_v2(
    p_product_id UUID,
    p_variant_id UUID,
    p_name TEXT,
    p_category_id UUID,
    p_description TEXT,
    p_price NUMERIC,
    p_compare_at_price NUMERIC,
    p_is_active BOOLEAN,
    p_expected_stock INTEGER,
    p_target_stock INTEGER,
    p_stock_reason TEXT,
    p_brand TEXT,
    p_material TEXT,
    p_country_of_origin TEXT,
    p_manufacturer_info TEXT,
    p_weight_g NUMERIC,
    p_length_cm NUMERIC,
    p_width_cm NUMERIC,
    p_height_cm NUMERIC,
    p_is_fragile BOOLEAN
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
    SELECT product_type INTO v_product_type FROM public.products WHERE id = p_product_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', p_product_id;
    END IF;
    IF v_product_type = 'variable' THEN
        RAISE EXCEPTION 'Variable products cannot be edited via the simple product flow.';
    END IF;

    IF p_is_active IS NULL OR p_price IS NULL OR p_price < 0
       OR p_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_price <> pg_catalog.round(p_price, 2)
       OR (p_compare_at_price IS NOT NULL AND (p_compare_at_price < 0 OR p_compare_at_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_compare_at_price <> pg_catalog.round(p_compare_at_price, 2))) THEN
        RAISE EXCEPTION 'Invalid price or product status.';
    END IF;

    IF p_weight_g IS NOT NULL AND (p_weight_g <= 0 OR p_weight_g::text IN ('NaN', 'Infinity', '-Infinity')) THEN
        RAISE EXCEPTION 'Weight must be greater than 0 and finite.';
    END IF;
    IF p_length_cm IS NOT NULL AND (
        p_length_cm <= 0 OR p_length_cm::text IN ('NaN', 'Infinity', '-Infinity') OR
        p_width_cm <= 0 OR p_width_cm::text IN ('NaN', 'Infinity', '-Infinity') OR
        p_height_cm <= 0 OR p_height_cm::text IN ('NaN', 'Infinity', '-Infinity')
    ) THEN
        RAISE EXCEPTION 'Dimensions must be greater than 0 and finite.';
    END IF;
    IF (p_length_cm IS NULL AND (p_width_cm IS NOT NULL OR p_height_cm IS NOT NULL)) OR
       (p_width_cm IS NULL AND (p_length_cm IS NOT NULL OR p_height_cm IS NOT NULL)) OR
       (p_height_cm IS NULL AND (p_length_cm IS NOT NULL OR p_width_cm IS NOT NULL)) THEN
        RAISE EXCEPTION 'All three dimensions (length, width, height) must be provided together, or none at all.';
    END IF;

    IF (SELECT count(*) FROM public.product_variants WHERE product_id = p_product_id) <> 1 THEN
        RAISE EXCEPTION 'Simple product must have exactly one variant.';
    END IF;

    -- Lock Variant Row
    SELECT id, product_id, is_default, stock_quantity, is_active
    INTO v_variant_record
    FROM public.product_variants
    WHERE id = p_variant_id
      AND product_id = p_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Variant not found: %', p_variant_id;
    END IF;
    IF v_variant_record.product_id <> p_product_id THEN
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

    IF (p_expected_stock IS NULL) <> (p_target_stock IS NULL) THEN
        RAISE EXCEPTION 'Expected stock and target stock must be supplied together.';
    END IF;

    IF p_expected_stock IS NOT NULL AND p_target_stock IS NOT NULL THEN
        IF p_target_stock < 0 OR p_expected_stock < 0 THEN
            RAISE EXCEPTION 'Stock quantities cannot be negative.';
        END IF;
        IF v_variant_record.stock_quantity <> p_expected_stock THEN
            RAISE EXCEPTION 'Stale stock edit: The physical stock changed since you opened this page. Please refresh and try again.';
        END IF;

        v_diff := p_target_stock - v_variant_record.stock_quantity;

        IF v_diff <> 0 THEN
            IF pg_catalog.btrim(COALESCE(p_stock_reason, '')) = '' THEN
                RAISE EXCEPTION 'A reason must be provided when adjusting stock.';
            END IF;

            SELECT COALESCE(SUM(quantity), 0) INTO v_reserved_stock
            FROM public.inventory_reservations
            WHERE variant_id = p_variant_id
              AND status = 'active'
              AND expires_at > NOW();

            IF p_target_stock < v_reserved_stock THEN
                RAISE EXCEPTION 'Cannot reduce stock below active reservations (%).', v_reserved_stock;
            END IF;

            IF NOT v_variant_record.is_active AND NOT p_is_active THEN
                 RAISE EXCEPTION 'Cannot adjust stock for an inactive variant.';
            END IF;

            IF v_diff > 0 THEN v_movement_type := 'adjustment_in'; ELSE v_movement_type := 'adjustment_out'; END IF;

            INSERT INTO public.inventory_movements (
                variant_id, movement_type, quantity, quantity_before, quantity_after, reference_type, notes, created_by
            ) VALUES (
                p_variant_id, v_movement_type, v_diff, v_variant_record.stock_quantity, p_target_stock, 'manual_adjustment', p_stock_reason, v_user_id
            );

            UPDATE public.product_variants
            SET stock_quantity = p_target_stock
            WHERE id = p_variant_id;
        END IF;
    END IF;

    UPDATE public.products
    SET name = p_name,
        category_id = p_category_id,
        description = p_description,
        price = p_price,
        compare_at_price = p_compare_at_price,
        is_active = p_is_active,
        stock_quantity = (SELECT v.stock_quantity FROM public.product_variants v WHERE v.id = p_variant_id),
        brand = p_brand,
        material = p_material,
        country_of_origin = p_country_of_origin,
        manufacturer_info = p_manufacturer_info,
        updated_at = NOW()
    WHERE id = p_product_id;

    UPDATE public.product_variants
    SET price = p_price,
        compare_at_price = p_compare_at_price,
        is_active = p_is_active,
        weight_g = p_weight_g,
        length_cm = p_length_cm,
        width_cm = p_width_cm,
        height_cm = p_height_cm,
        is_fragile = COALESCE(p_is_fragile, false),
        updated_at = NOW()
    WHERE id = p_variant_id;

    RETURN pg_catalog.jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.update_simple_product_and_variant_v2(UUID, UUID, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_simple_product_and_variant_v2(UUID, UUID, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN) TO authenticated;

-- ============================================================
-- 4. NEW RPC: save_variable_product_v2
-- ============================================================

CREATE OR REPLACE FUNCTION public.save_variable_product_v2(
    p_product_id UUID,
    p_name TEXT,
    p_slug TEXT,
    p_category_id UUID,
    p_description TEXT,
    p_is_active BOOLEAN,
    p_brand TEXT,
    p_material TEXT,
    p_country_of_origin TEXT,
    p_manufacturer_info TEXT,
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
    v_weight_g NUMERIC;
    v_length_cm NUMERIC;
    v_width_cm NUMERIC;
    v_height_cm NUMERIC;
    v_is_fragile BOOLEAN;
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

        -- Apply canonicalize test
        BEGIN
            PERFORM public.canonicalize_attributes(v_variant->'attributes');
        EXCEPTION WHEN SQLSTATE '22023' THEN
            RAISE EXCEPTION 'Invalid attributes: %', SQLERRM;
        END;

        IF pg_catalog.jsonb_typeof(v_variant->'is_default') IS DISTINCT FROM 'boolean'
           OR pg_catalog.jsonb_typeof(v_variant->'is_active') IS DISTINCT FROM 'boolean' THEN
            RAISE EXCEPTION 'Variant default and active flags must be booleans.';
        END IF;
        IF (v_variant ? 'is_fragile') AND pg_catalog.jsonb_typeof(v_variant->'is_fragile') NOT IN ('boolean', 'null') THEN
            RAISE EXCEPTION 'Variant is_fragile flag must be boolean.';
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
        IF v_price IS NULL OR v_price < 0 OR v_price::text IN ('NaN', 'Infinity', '-Infinity') OR v_price <> pg_catalog.round(v_price, 2)
           OR (v_compare IS NOT NULL AND (v_compare < 0 OR v_compare::text IN ('NaN', 'Infinity', '-Infinity') OR v_compare <> pg_catalog.round(v_compare, 2))) THEN
            RAISE EXCEPTION 'Invalid variant price.';
        END IF;

        v_weight_g := (v_variant->>'weight_g')::NUMERIC;
        v_length_cm := (v_variant->>'length_cm')::NUMERIC;
        v_width_cm := (v_variant->>'width_cm')::NUMERIC;
        v_height_cm := (v_variant->>'height_cm')::NUMERIC;

        IF v_weight_g IS NOT NULL AND (v_weight_g <= 0 OR v_weight_g::text IN ('NaN', 'Infinity', '-Infinity')) THEN
            RAISE EXCEPTION 'Weight must be greater than 0 and finite.';
        END IF;
        IF v_length_cm IS NOT NULL AND (
            v_length_cm <= 0 OR v_length_cm::text IN ('NaN', 'Infinity', '-Infinity') OR
            v_width_cm <= 0 OR v_width_cm::text IN ('NaN', 'Infinity', '-Infinity') OR
            v_height_cm <= 0 OR v_height_cm::text IN ('NaN', 'Infinity', '-Infinity')
        ) THEN
            RAISE EXCEPTION 'Dimensions must be greater than 0 and finite.';
        END IF;
        IF (v_length_cm IS NULL AND (v_width_cm IS NOT NULL OR v_height_cm IS NOT NULL)) OR
           (v_width_cm IS NULL AND (v_length_cm IS NOT NULL OR v_height_cm IS NOT NULL)) OR
           (v_height_cm IS NULL AND (v_length_cm IS NOT NULL OR v_width_cm IS NOT NULL)) THEN
            RAISE EXCEPTION 'All three dimensions (length, width, height) must be provided together, or none at all.';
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
            IF v_product_type = 'variable' AND public.canonicalize_attributes(v_existing_variant.attributes) IS DISTINCT FROM public.canonicalize_attributes(v_variant->'attributes') THEN
                RAISE EXCEPTION 'Existing variant attributes cannot be reassigned. Preserve the variant or create a new combination.';
            END IF;
            SELECT COALESCE(sum(r.quantity), 0) INTO v_reserved FROM public.inventory_reservations r
            WHERE r.variant_id = v_var_id AND r.status = 'active' AND r.expires_at > NOW();
            IF v_reserved > 0 AND (NOT p_is_active OR NOT v_is_active_var OR public.canonicalize_attributes(v_existing_variant.attributes) IS DISTINCT FROM public.canonicalize_attributes(v_variant->'attributes')) THEN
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
        GROUP BY public.canonicalize_attributes(j.value->'attributes') HAVING count(*) > 1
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

    IF p_product_id IS NULL THEN
        INSERT INTO public.products (
            name, slug, category_id, description, is_active, sku, product_type, price, stock_quantity,
            brand, material, country_of_origin, manufacturer_info
        )
        VALUES (
            p_name, p_slug, p_category_id, p_description, p_is_active, public.generate_next_sku(), 'variable', 0, 0,
            p_brand, p_material, p_country_of_origin, p_manufacturer_info
        )
        RETURNING id INTO v_prod_id;
    ELSE
        UPDATE public.products SET name = p_name, category_id = p_category_id,
            description = p_description, is_active = p_is_active, product_type = 'variable',
            brand = p_brand, material = p_material, country_of_origin = p_country_of_origin, manufacturer_info = p_manufacturer_info,
            updated_at = NOW()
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
            v_weight_g := (v_variant->>'weight_g')::NUMERIC;
            v_length_cm := (v_variant->>'length_cm')::NUMERIC;
            v_width_cm := (v_variant->>'width_cm')::NUMERIC;
            v_height_cm := (v_variant->>'height_cm')::NUMERIC;
            v_is_fragile := COALESCE((v_variant->>'is_fragile')::BOOLEAN, false);

            INSERT INTO public.product_variants (
                product_id, sku, attributes, price, compare_at_price, stock_quantity, is_default, is_active,
                weight_g, length_cm, width_cm, height_cm, is_fragile
            )
            VALUES (
                v_prod_id, public.generate_next_sku(), v_variant->'attributes', v_price, v_compare, v_target, v_is_default, v_is_active_var,
                v_weight_g, v_length_cm, v_width_cm, v_height_cm, v_is_fragile
            )
            RETURNING id INTO v_var_id;
            INSERT INTO public.inventory_movements (variant_id, movement_type, quantity, quantity_before, quantity_after, notes, created_by)
            VALUES (v_var_id, 'opening_stock', v_target, 0, v_target, 'Initial stock for new variant', v_user_id);
        ELSE
            SELECT * INTO v_existing_variant FROM public.product_variants WHERE id = v_var_id AND product_id = v_prod_id;
            IF NOT FOUND THEN RAISE EXCEPTION 'Variant not found.'; END IF;

            IF v_variant ? 'weight_g' THEN v_weight_g := (v_variant->>'weight_g')::NUMERIC; ELSE v_weight_g := v_existing_variant.weight_g; END IF;
            IF v_variant ? 'length_cm' THEN v_length_cm := (v_variant->>'length_cm')::NUMERIC; ELSE v_length_cm := v_existing_variant.length_cm; END IF;
            IF v_variant ? 'width_cm' THEN v_width_cm := (v_variant->>'width_cm')::NUMERIC; ELSE v_width_cm := v_existing_variant.width_cm; END IF;
            IF v_variant ? 'height_cm' THEN v_height_cm := (v_variant->>'height_cm')::NUMERIC; ELSE v_height_cm := v_existing_variant.height_cm; END IF;
            IF v_variant ? 'is_fragile' THEN v_is_fragile := COALESCE((v_variant->>'is_fragile')::BOOLEAN, false); ELSE v_is_fragile := v_existing_variant.is_fragile; END IF;

            v_target := COALESCE(v_target, v_existing_variant.stock_quantity);
            v_diff := v_target - v_existing_variant.stock_quantity;
            IF v_diff <> 0 THEN
                INSERT INTO public.inventory_movements (variant_id, movement_type, quantity, quantity_before, quantity_after, reference_type, notes, created_by)
                VALUES (v_var_id, CASE WHEN v_diff > 0 THEN 'adjustment_in' ELSE 'adjustment_out' END,
                    v_diff, v_existing_variant.stock_quantity, v_target, 'manual_adjustment', v_variant->>'stock_reason', v_user_id);
            END IF;

            UPDATE public.product_variants SET
                attributes = v_variant->'attributes',
                is_default = v_is_default,
                is_active = v_is_active_var,
                price = v_price,
                compare_at_price = v_compare,
                stock_quantity = v_target,
                weight_g = v_weight_g,
                length_cm = v_length_cm,
                width_cm = v_width_cm,
                height_cm = v_height_cm,
                is_fragile = v_is_fragile,
                updated_at = NOW()
            WHERE id = v_var_id AND product_id = v_prod_id;
        END IF;
    END LOOP;

    IF (SELECT count(*) FROM public.product_variants WHERE product_id = v_prod_id AND is_default) <> 1 THEN
        RAISE EXCEPTION 'A single default variant must be maintained.';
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

REVOKE ALL ON FUNCTION public.save_variable_product_v2(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_variable_product_v2(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, JSONB) TO authenticated;

-- ============================================================
-- 5. REDEFINE LEGACY V1 WRAPPERS (TO PRESERVE SLUGS & MEASUREMENTS)
-- ============================================================

CREATE OR REPLACE FUNCTION public.create_simple_product_with_variant(
    p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC, p_stock_quantity INTEGER, p_is_active BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_user_id UUID := auth.uid();
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can create products.';
    END IF;

    RETURN public.create_simple_product_with_variant_v2(
        p_name, p_slug, p_category_id, p_description, p_price, p_compare_at_price, p_stock_quantity, p_is_active,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_simple_product_with_variant(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_simple_product_with_variant(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_simple_product_and_variant(
    p_product_id UUID, p_variant_id UUID, p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC, p_is_active BOOLEAN, p_expected_stock INTEGER, p_target_stock INTEGER, p_stock_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_brand TEXT := NULL;
    v_material TEXT := NULL;
    v_country TEXT := NULL;
    v_mfg TEXT := NULL;
    v_weight_g NUMERIC := NULL;
    v_length_cm NUMERIC := NULL;
    v_width_cm NUMERIC := NULL;
    v_height_cm NUMERIC := NULL;
    v_is_fragile BOOLEAN := false;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can update products.';
    END IF;

    -- V2 maintains identical locks internally, but to be strictly safe and preserve legacy concurrency semantics,
    -- we lock parent then variant here, BEFORE reading the legacy metadata to pass into V2.
    SELECT brand, material, country_of_origin, manufacturer_info
    INTO v_brand, v_material, v_country, v_mfg
    FROM public.products WHERE id = p_product_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product not found.'; END IF;

    SELECT weight_g, length_cm, width_cm, height_cm, is_fragile
    INTO v_weight_g, v_length_cm, v_width_cm, v_height_cm, v_is_fragile
    FROM public.product_variants WHERE id = p_variant_id AND product_id = p_product_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Variant not found.'; END IF;

    RETURN public.update_simple_product_and_variant_v2(
        p_product_id, p_variant_id, p_name, p_category_id, p_description, p_price, p_compare_at_price, p_is_active, p_expected_stock, p_target_stock, p_stock_reason,
        v_brand, v_material, v_country, v_mfg,
        v_weight_g, v_length_cm, v_width_cm, v_height_cm, v_is_fragile
    );
END;
$$;

REVOKE ALL ON FUNCTION public.update_simple_product_and_variant(UUID, UUID, TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_simple_product_and_variant(UUID, UUID, TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.save_variable_product(
    p_product_id UUID, p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_is_active BOOLEAN, p_variants JSONB
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_brand TEXT := NULL;
    v_material TEXT := NULL;
    v_country TEXT := NULL;
    v_mfg TEXT := NULL;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can update products.';
    END IF;

    IF p_product_id IS NOT NULL THEN
        -- Securely read existing parent metadata before V2 mutation.
        SELECT brand, material, country_of_origin, manufacturer_info
        INTO v_brand, v_material, v_country, v_mfg
        FROM public.products WHERE id = p_product_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Product not found.'; END IF;
    END IF;

    RETURN public.save_variable_product_v2(
        p_product_id, p_name, p_slug, p_category_id, p_description, p_is_active,
        v_brand, v_material, v_country, v_mfg,
        p_variants
    );
END;
$$;

REVOKE ALL ON FUNCTION public.save_variable_product(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_variable_product(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, JSONB) TO authenticated;

DO $$
DECLARE
    v_admin_id UUID;
    v_non_admin_id UUID;
    v_cat_id UUID;
    v_res JSONB;
    v_prod_id UUID;
    v_var_id UUID;
    v_sku TEXT;
    v_other_var_id UUID;
    v_order_id UUID;
    v_slug_suffix TEXT := '-' || gen_random_uuid()::text;
    v_before_product JSONB;
    v_before_variant JSONB;
    v_before_movements JSONB;
    v_after_movements JSONB;
    v_bad_weight NUMERIC;
    v_legacy_id UUID;
    v_legacy_variant UUID;
BEGIN
    -- 1. Setup Auth
    SELECT u.id INTO v_admin_id FROM auth.users u JOIN public.admin_users a ON u.id = a.id LIMIT 1;
    SELECT u.id INTO v_non_admin_id FROM auth.users u JOIN public.profiles pr ON pr.id = u.id WHERE NOT EXISTS (SELECT 1 FROM public.admin_users a WHERE a.id = u.id) LIMIT 1;

    IF v_admin_id IS NULL THEN RAISE EXCEPTION 'No admin user found for tests.'; END IF;
    IF v_non_admin_id IS NULL THEN RAISE EXCEPTION 'No non-admin user found for tests.'; END IF;

    -- Set local auth config to admin
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    PERFORM set_config('request.jwt.claims', format('{"role":"authenticated", "sub":"%s"}', v_admin_id), true);

    IF auth.uid() IS NULL OR auth.uid() <> v_admin_id THEN
        RAISE EXCEPTION 'Failed to set transaction-local auth.uid()';
    END IF;
    IF public.is_admin(auth.uid()) IS NOT TRUE THEN
        RAISE EXCEPTION 'public.is_admin() failed to recognize admin user';
    END IF;

    INSERT INTO public.categories (title, slug) VALUES ('Test Cat', 'test-cat' || v_slug_suffix) RETURNING id INTO v_cat_id;

    -- 2. Legacy creation and metadata preservation
    v_res := public.create_simple_product_with_variant(
        'Legacy Simple', 'legacy-simple' || v_slug_suffix, v_cat_id, 'Desc', 10.0, NULL, 100, true
    );
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = (v_res->>'product_id')::UUID AND product_type = 'simple') THEN
        RAISE EXCEPTION 'Legacy creation failed';
    END IF;

    -- 3. Simple product creation with measurements
    v_res := public.create_simple_product_with_variant_v2(
        'Simple V2', 'simple-v2' || v_slug_suffix, v_cat_id, 'Desc', 10.0, NULL, 100, true,
        'BrandX', 'Metal', 'US', 'Mfg Info',
        50.5, 10, 5, 2, true
    );
    v_prod_id := (v_res->>'product_id')::UUID;
    v_var_id := (v_res->>'variant_id')::UUID;
    v_sku := v_res->>'sku';

    IF NOT EXISTS (
        SELECT 1 FROM public.products p
        JOIN public.product_variants v ON v.product_id = p.id
        WHERE p.id = v_prod_id AND v.weight_g = 50.5 AND v.is_fragile = true AND p.brand = 'BrandX'
    ) THEN RAISE EXCEPTION 'Simple V2 creation failed to save measurements'; END IF;

    -- 4. Simple product update with invalid measurements (negative)
    BEGIN
        PERFORM public.update_simple_product_and_variant_v2(
            v_prod_id, v_var_id, 'Simple V2 Updated', v_cat_id, 'Desc', 15.0, NULL, true, 100, 100, '',
            'BrandX', 'Metal', 'US', 'Mfg Info',
            -5, 10, 5, 2, false
        );
        RAISE EXCEPTION 'EXPECTED_FAIL_DID_NOT_OCCUR';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM = 'EXPECTED_FAIL_DID_NOT_OCCUR' THEN RAISE EXCEPTION 'Negative weight test failed.'; END IF;
        IF SQLERRM NOT ILIKE '%Weight must be greater than 0%' THEN RAISE EXCEPTION 'Unexpected error: %', SQLERRM; END IF;
    END;

    -- 5. Check zero weight, partial dimensions, successful update and legacy preservation.
    FOREACH v_bad_weight IN ARRAY ARRAY[0::numeric, 'NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]
    LOOP
        BEGIN
            PERFORM public.update_simple_product_and_variant_v2(
                v_prod_id, v_var_id, 'Invalid weight', v_cat_id, 'Desc', 15, NULL, true, 100, 100, '',
                'BrandX', 'Metal', 'US', 'Mfg Info', v_bad_weight, 10, 5, 2, true);
            RAISE EXCEPTION 'EXPECTED_FAIL_DID_NOT_OCCUR';
        EXCEPTION WHEN OTHERS THEN
            IF SQLERRM <> 'Weight must be greater than 0 and finite.' THEN RAISE; END IF;
        END;
    END LOOP;
    BEGIN
        PERFORM public.update_simple_product_and_variant_v2(
            v_prod_id, v_var_id, 'Partial dimensions', v_cat_id, 'Desc', 15, NULL, true, 100, 100, '',
            'BrandX', 'Metal', 'US', 'Mfg Info', 50.5, 10, NULL, 2, true);
        RAISE EXCEPTION 'EXPECTED_FAIL_DID_NOT_OCCUR';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT ILIKE 'All three dimensions%' THEN RAISE; END IF;
    END;

    PERFORM public.update_simple_product_and_variant_v2(
        v_prod_id, v_var_id, 'Simple updated', v_cat_id, 'Desc', 15, NULL, true, 100, 100, '',
        'BrandY', 'Metal', 'US', 'Mfg Info', 50.5, 10, 5, 2, true);
    IF NOT EXISTS (SELECT 1 FROM public.products p JOIN public.product_variants v ON v.product_id = p.id
        WHERE p.id = v_prod_id AND v.id = v_var_id AND p.name = 'Simple updated' AND p.price = 15
        AND p.brand = 'BrandY' AND v.weight_g = 50.5 AND v.length_cm = 10 AND v.width_cm = 5 AND v.height_cm = 2 AND v.is_fragile)
    THEN RAISE EXCEPTION 'V2 simple update failed'; END IF;

    PERFORM public.update_simple_product_and_variant(
        v_prod_id, v_var_id, 'Legacy updated', 'ignored-slug', v_cat_id, 'Desc', 15, NULL, true, 100, 100, '');
    IF NOT EXISTS (SELECT 1 FROM public.products p JOIN public.product_variants v ON v.product_id = p.id
        WHERE p.id = v_prod_id AND v.id = v_var_id AND p.slug = 'simple-v2' || v_slug_suffix
        AND p.brand = 'BrandY' AND p.material = 'Metal' AND p.country_of_origin = 'US' AND p.manufacturer_info = 'Mfg Info'
        AND v.weight_g = 50.5 AND v.length_cm = 10 AND v.width_cm = 5 AND v.height_cm = 2 AND v.is_fragile)
    THEN RAISE EXCEPTION 'Legacy simple update failed to preserve metadata'; END IF;

    -- Snapshot complete product, variant and inventory ledger before expected rejection.
    SELECT to_jsonb(p) INTO v_before_product FROM public.products p WHERE p.id = v_prod_id;
    SELECT to_jsonb(v) INTO v_before_variant FROM public.product_variants v WHERE v.id = v_var_id;
    SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.id), '[]'::jsonb) INTO v_before_movements
    FROM public.inventory_movements m WHERE m.variant_id = v_var_id;

    BEGIN
        PERFORM public.update_simple_product_and_variant_v2(
            v_prod_id, v_var_id, 'Fail Name', v_cat_id, 'Desc', 15, NULL, true, 100, 120, '',
            'BrandY', 'Wood', 'CA', 'Mfg Info 2', 60, 12, 6, 3, false);
        RAISE EXCEPTION 'EXPECTED_FAIL_DID_NOT_OCCUR';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'A reason must be provided when adjusting stock.' THEN RAISE; END IF;
    END;
    SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.id), '[]'::jsonb) INTO v_after_movements
    FROM public.inventory_movements m WHERE m.variant_id = v_var_id;
    IF (SELECT to_jsonb(p) FROM public.products p WHERE p.id = v_prod_id) IS DISTINCT FROM v_before_product
       OR (SELECT to_jsonb(v) FROM public.product_variants v WHERE v.id = v_var_id) IS DISTINCT FROM v_before_variant
       OR v_before_movements IS DISTINCT FROM v_after_movements
    THEN RAISE EXCEPTION 'Rejected mutation changed product, variant or inventory history'; END IF;

    -- Legacy variable creation and subsequent V2/legacy updates.
    v_res := public.save_variable_product(NULL, 'Legacy variable', 'legacy-var' || v_slug_suffix,
        v_cat_id, 'Desc', true, jsonb_build_array(jsonb_build_object(
            'is_default', true, 'is_active', true, 'price', 20, 'target_stock', 5,
            'attributes', jsonb_build_object('size', 'S'))));
    v_legacy_id := (v_res->>'product_id')::uuid;
    SELECT id INTO v_legacy_variant FROM public.product_variants WHERE product_id = v_legacy_id AND is_default;
    IF v_legacy_variant IS NULL THEN RAISE EXCEPTION 'Legacy variable creation failed'; END IF;
    PERFORM public.save_variable_product_v2(v_legacy_id, 'Variable updated', 'ignored', v_cat_id, 'Desc', true,
        'BrandZ', 'Plastic', 'IN', NULL, jsonb_build_array(jsonb_build_object(
            'id', v_legacy_variant, 'is_default', true, 'is_active', true, 'price', 22,
            'attributes', jsonb_build_object('size', 'S'), 'weight_g', 75,
            'length_cm', 6, 'width_cm', 4, 'height_cm', 3, 'is_fragile', true)));
    PERFORM public.save_variable_product(v_legacy_id, 'Legacy variable updated', 'ignored', v_cat_id, 'Desc', true,
        jsonb_build_array(jsonb_build_object('id', v_legacy_variant, 'is_default', true,
            'is_active', true, 'price', 23, 'attributes', jsonb_build_object('size', 'S'))));
    IF NOT EXISTS (SELECT 1 FROM public.products p JOIN public.product_variants v ON v.product_id = p.id
        WHERE p.id = v_legacy_id AND v.id = v_legacy_variant AND p.slug = 'legacy-var' || v_slug_suffix
        AND p.brand = 'BrandZ' AND p.price = 23 AND p.stock_quantity = 5
        AND v.weight_g = 75 AND v.length_cm = 6 AND v.width_cm = 4 AND v.height_cm = 3 AND v.is_fragile)
    THEN RAISE EXCEPTION 'Legacy variable update did not preserve V2 information'; END IF;

    -- 6. Canonical duplicate test using NEW product
    BEGIN
        PERFORM public.save_variable_product_v2(
            NULL, 'Dup Var', 'dup-var' || v_slug_suffix, v_cat_id, 'Desc', true,
            'BrandY', 'Plastic', 'UK', NULL,
            jsonb_build_array(
                jsonb_build_object('is_default', true, 'is_active', true, 'price', 20, 'target_stock', 50, 'attributes', jsonb_build_object('size', 'Gold')),
                jsonb_build_object('is_default', false, 'is_active', true, 'price', 25, 'target_stock', 30, 'attributes', jsonb_build_object('size', 'gold'))
            )
        );
        RAISE EXCEPTION 'EXPECTED_FAIL_DID_NOT_OCCUR';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM = 'EXPECTED_FAIL_DID_NOT_OCCUR' THEN RAISE EXCEPTION 'Canonical duplicate test failed.'; END IF;
        IF SQLERRM NOT ILIKE '%Duplicate active attribute combinations%' THEN RAISE EXCEPTION 'Unexpected error: %', SQLERRM; END IF;
    END;

    -- 7. Reject NaN/Infinity in JSONB measurement
    BEGIN
        PERFORM public.save_variable_product_v2(
            NULL, 'Var NaN', 'var-nan' || v_slug_suffix, v_cat_id, 'Desc', true,
            'BrandY', 'Plastic', 'UK', NULL,
            jsonb_build_array(
                jsonb_build_object('is_default', true, 'is_active', true, 'price', 20, 'target_stock', 50, 'attributes', jsonb_build_object('size', 'S'), 'weight_g', 'NaN')
            )
        );
        RAISE EXCEPTION 'EXPECTED_FAIL_DID_NOT_OCCUR';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM = 'EXPECTED_FAIL_DID_NOT_OCCUR' THEN RAISE EXCEPTION 'NaN test failed.'; END IF;
        IF SQLERRM NOT ILIKE '%invalid input syntax for type numeric%' AND SQLERRM NOT ILIKE '%greater than 0 and finite%' THEN
            RAISE EXCEPTION 'Unexpected error: %', SQLERRM;
        END IF;
    END;

    BEGIN
        PERFORM public.save_variable_product_v2(
            NULL, 'Var Inf', 'var-inf' || v_slug_suffix, v_cat_id, 'Desc', true,
            'BrandY', 'Plastic', 'UK', NULL,
            jsonb_build_array(
                jsonb_build_object('is_default', true, 'is_active', true, 'price', 20, 'target_stock', 50, 'attributes', jsonb_build_object('size', 'S'), 'weight_g', 'Infinity')
            )
        );
        RAISE EXCEPTION 'EXPECTED_FAIL_DID_NOT_OCCUR';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM = 'EXPECTED_FAIL_DID_NOT_OCCUR' THEN RAISE EXCEPTION 'Infinity test failed.'; END IF;
        IF SQLERRM NOT ILIKE '%Weight must be greater than 0%' THEN RAISE EXCEPTION 'Unexpected error: %', SQLERRM; END IF;
    END;

    -- 8. Convert Simple to Variable
    v_res := public.save_variable_product_v2(
        v_prod_id, 'Converted Var', 'ignored-slug', v_cat_id, 'Desc', true,
        'BrandY', 'Wood', 'CA', 'Mfg Info 2',
        jsonb_build_array(
            jsonb_build_object(
                'id', v_var_id, 'is_default', true, 'is_active', true, 'price', 15.0,
                'target_stock', 100, 'expected_stock', 100, 'stock_reason', '',
                'attributes', jsonb_build_object('size', 'L')
            ),
            jsonb_build_object(
                'is_default', false, 'is_active', true, 'price', 18.0,
                'target_stock', 10, 'attributes', jsonb_build_object('size', 'XL')
            )
        )
    );

    SELECT id INTO v_other_var_id FROM public.product_variants WHERE product_id = v_prod_id AND id <> v_var_id LIMIT 1;

    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_prod_id AND slug = 'simple-v2' || v_slug_suffix AND product_type = 'variable') THEN
        RAISE EXCEPTION 'Failed to preserve slug during conversion to variable.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.product_variants WHERE id = v_var_id AND weight_g = 50.5 AND sku = v_sku AND stock_quantity = 100 AND length_cm = 10 AND width_cm = 5 AND height_cm = 2 AND is_fragile AND attributes->>'size' = 'L') THEN
        RAISE EXCEPTION 'Failed to preserve measurements and SKU during conversion.';
    END IF;
    IF (SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.id), '[]'::jsonb) FROM public.inventory_movements m WHERE m.variant_id = v_var_id) IS DISTINCT FROM v_before_movements THEN
        RAISE EXCEPTION 'Inventory history was corrupted during conversion.';
    END IF;

    -- 9. Active reservation protection (Valid Fixture)
    INSERT INTO public.orders (profile_id, status, total_amount) VALUES (v_non_admin_id, 'pending', 100.0) RETURNING id INTO v_order_id;
    INSERT INTO public.inventory_reservations (order_id, variant_id, quantity, status, expires_at)
    VALUES (v_order_id, v_var_id, 10, 'active', NOW() + INTERVAL '1 hour');

    BEGIN
        PERFORM public.save_variable_product_v2(
            v_prod_id, 'Converted Var', 'ignored-slug', v_cat_id, 'Desc', false, -- deactivate
            'BrandY', 'Wood', 'CA', 'Mfg Info 2',
            jsonb_build_array(
                jsonb_build_object(
                    'id', v_var_id, 'is_default', true, 'is_active', false, 'price', 15.0,
                    'target_stock', 100, 'expected_stock', 100, 'stock_reason', '',
                    'attributes', jsonb_build_object('size', 'L')
                ),
                jsonb_build_object(
                    'id', v_other_var_id, 'is_default', false, 'is_active', false, 'price', 18.0,
                    'target_stock', 10, 'expected_stock', 10, 'stock_reason', '',
                    'attributes', jsonb_build_object('size', 'XL')
                )
            )
        );
        RAISE EXCEPTION 'EXPECTED_FAIL_DID_NOT_OCCUR';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM = 'EXPECTED_FAIL_DID_NOT_OCCUR' THEN RAISE EXCEPTION 'Reservation test failed.'; END IF;
        IF SQLERRM NOT ILIKE '%Cannot deactivate or reassign a variant with active reservations%' THEN RAISE EXCEPTION 'Unexpected error: %', SQLERRM; END IF;
    END;

    -- 10. All-inactive variant test
    v_res := public.save_variable_product_v2(
        NULL, 'Inactive Var', 'inactive-var' || v_slug_suffix, v_cat_id, 'Desc', false,
        'BrandY', 'Plastic', 'UK', NULL,
        jsonb_build_array(
            jsonb_build_object('is_default', true, 'is_active', false, 'price', 20, 'target_stock', 50, 'attributes', jsonb_build_object('size', 'S')),
            jsonb_build_object('is_default', false, 'is_active', false, 'price', 25, 'target_stock', 30, 'attributes', jsonb_build_object('size', 'M'))
        )
    );
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = (v_res->>'product_id')::UUID AND is_active = false AND stock_quantity = 50 AND price = 20) THEN
        RAISE EXCEPTION 'All-inactive variable product creation failed.';
    END IF;

    -- 11. Authenticated non-admin rejection
    PERFORM set_config('request.jwt.claim.sub', v_non_admin_id::text, true);
    PERFORM set_config('request.jwt.claims', format('{"role":"authenticated", "sub":"%s"}', v_non_admin_id), true);
    IF auth.uid() IS DISTINCT FROM v_non_admin_id THEN RAISE EXCEPTION 'Failed to switch to non-admin auth.uid()'; END IF;
    IF public.is_admin(auth.uid()) IS DISTINCT FROM false THEN RAISE EXCEPTION 'public.is_admin() incorrectly returning true for non-admin'; END IF;

    BEGIN
        PERFORM public.create_simple_product_with_variant_v2(
            'Simple V2', 'simple-v2-nonadmin' || v_slug_suffix, v_cat_id, 'Desc', 10.0, NULL, 100, true,
            NULL, NULL, NULL, NULL,
            NULL, NULL, NULL, NULL, false
        );
        RAISE EXCEPTION 'EXPECTED_FAIL_DID_NOT_OCCUR';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM = 'EXPECTED_FAIL_DID_NOT_OCCUR' THEN RAISE EXCEPTION 'Non-admin authorization test failed.'; END IF;
        IF SQLERRM NOT ILIKE '%Unauthorized%' THEN RAISE EXCEPTION 'Unexpected error: %', SQLERRM; END IF;
    END;

    -- 12. RPC Execution Privileges (Anonymous vs Authenticated)
    IF has_function_privilege('anon', 'public.create_simple_product_with_variant_v2(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN)', 'EXECUTE') THEN RAISE EXCEPTION 'anon should not have execute'; END IF;
    IF has_function_privilege('anon', 'public.update_simple_product_and_variant_v2(UUID, UUID, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN)', 'EXECUTE') THEN RAISE EXCEPTION 'anon should not have execute'; END IF;
    IF has_function_privilege('anon', 'public.save_variable_product_v2(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, JSONB)', 'EXECUTE') THEN RAISE EXCEPTION 'anon should not have execute'; END IF;
    IF has_function_privilege('anon', 'public.create_simple_product_with_variant(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN)', 'EXECUTE') THEN RAISE EXCEPTION 'anon should not have execute'; END IF;
    IF has_function_privilege('anon', 'public.update_simple_product_and_variant(UUID, UUID, TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT)', 'EXECUTE') THEN RAISE EXCEPTION 'anon should not have execute'; END IF;
    IF has_function_privilege('anon', 'public.save_variable_product(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, JSONB)', 'EXECUTE') THEN RAISE EXCEPTION 'anon should not have execute'; END IF;

    IF NOT has_function_privilege('authenticated', 'public.create_simple_product_with_variant_v2(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN)', 'EXECUTE') THEN RAISE EXCEPTION 'authenticated should have execute'; END IF;
    IF NOT has_function_privilege('authenticated', 'public.update_simple_product_and_variant_v2(UUID, UUID, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN)', 'EXECUTE') THEN RAISE EXCEPTION 'authenticated should have execute'; END IF;
    IF NOT has_function_privilege('authenticated', 'public.save_variable_product_v2(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, JSONB)', 'EXECUTE') THEN RAISE EXCEPTION 'authenticated should have execute'; END IF;
    IF NOT has_function_privilege('authenticated', 'public.create_simple_product_with_variant(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN)', 'EXECUTE') THEN RAISE EXCEPTION 'authenticated should have execute'; END IF;
    IF NOT has_function_privilege('authenticated', 'public.update_simple_product_and_variant(UUID, UUID, TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT)', 'EXECUTE') THEN RAISE EXCEPTION 'authenticated should have execute'; END IF;
    IF NOT has_function_privilege('authenticated', 'public.save_variable_product(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, JSONB)', 'EXECUTE') THEN RAISE EXCEPTION 'authenticated should have execute'; END IF;

    RAISE NOTICE 'ALL INTEGRATION TESTS PASSED!';
END
$$;

ROLLBACK;
