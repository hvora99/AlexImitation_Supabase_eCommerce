BEGIN;

-- 1. ADD NEW COLUMNS TO PRODUCT VARIANTS
ALTER TABLE public.product_variants
    ADD COLUMN mrp NUMERIC CHECK (mrp IS NULL OR (mrp >= 0 AND mrp = pg_catalog.round(mrp, 2) AND mrp::text NOT IN ('NaN', 'Infinity', '-Infinity'))),
    ADD COLUMN hsn_code TEXT CHECK (hsn_code IS NULL OR (pg_catalog.btrim(hsn_code) <> '' AND pg_catalog.btrim(hsn_code) ~ '^[0-9]{4,8}$')),
    ADD COLUMN gst_rate NUMERIC CHECK (gst_rate IS NULL OR (gst_rate >= 0 AND gst_rate <= 100 AND gst_rate = pg_catalog.round(gst_rate, 2) AND gst_rate::text NOT IN ('NaN', 'Infinity', '-Infinity')));

-- 2. CREATE PRODUCT VARIANT COSTS TABLE
CREATE TABLE public.product_variant_costs (
    variant_id UUID PRIMARY KEY REFERENCES public.product_variants(id) ON DELETE CASCADE,
    cost_price NUMERIC CHECK (cost_price IS NULL OR (cost_price >= 0 AND cost_price = pg_catalog.round(cost_price, 2) AND cost_price::text NOT IN ('NaN', 'Infinity', '-Infinity'))),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION public.sync_product_variant_costs_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_sync_product_variant_costs_updated_at
BEFORE UPDATE ON public.product_variant_costs
FOR EACH ROW EXECUTE FUNCTION public.sync_product_variant_costs_updated_at();

-- TABLE SECURITY FOR COSTS
ALTER TABLE public.product_variant_costs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow admin read access on product_variant_costs" ON public.product_variant_costs
    FOR SELECT TO authenticated
    USING (public.is_admin(auth.uid()));

REVOKE ALL PRIVILEGES ON TABLE public.product_variant_costs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.product_variant_costs TO authenticated;
GRANT ALL ON TABLE public.product_variant_costs TO service_role;

-- ============================================================
-- 3. NEW RPC: create_simple_product_with_variant_v4
-- ============================================================

CREATE OR REPLACE FUNCTION public.create_simple_product_with_variant_v4(
    p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC,
    p_stock_quantity INTEGER, p_is_active BOOLEAN, p_brand TEXT, p_material TEXT, p_country_of_origin TEXT,
    p_manufacturer_info TEXT, p_weight_g NUMERIC, p_length_cm NUMERIC, p_width_cm NUMERIC, p_height_cm NUMERIC,
    p_is_fragile BOOLEAN, p_moq INTEGER, p_quantity_increment INTEGER, p_unit_of_sale TEXT, p_pieces_per_unit INTEGER,
    p_price_tiers JSONB, p_mrp NUMERIC, p_hsn_code TEXT, p_gst_rate NUMERIC, p_cost_price NUMERIC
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
    v_tier RECORD;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can create products.';
    END IF;
    IF p_stock_quantity IS NULL OR p_stock_quantity < 0 THEN RAISE EXCEPTION 'Stock quantity cannot be negative.'; END IF;

    IF p_is_active IS NULL OR p_price IS NULL OR p_price < 0
       OR p_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_price <> pg_catalog.round(p_price, 2)
       OR (p_compare_at_price IS NOT NULL AND (p_compare_at_price < 0 OR p_compare_at_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_compare_at_price <> pg_catalog.round(p_compare_at_price, 2))) THEN
        RAISE EXCEPTION 'Invalid price or product status.';
    END IF;

    IF p_mrp IS NOT NULL AND (p_mrp < 0 OR p_mrp::text IN ('NaN', 'Infinity', '-Infinity') OR p_mrp <> pg_catalog.round(p_mrp, 2)) THEN RAISE EXCEPTION 'Invalid MRP.'; END IF;
    IF p_gst_rate IS NOT NULL AND (p_gst_rate < 0 OR p_gst_rate > 100 OR p_gst_rate::text IN ('NaN', 'Infinity', '-Infinity') OR p_gst_rate <> pg_catalog.round(p_gst_rate, 2)) THEN RAISE EXCEPTION 'Invalid GST rate.'; END IF;
    IF p_cost_price IS NOT NULL AND (p_cost_price < 0 OR p_cost_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_cost_price <> pg_catalog.round(p_cost_price, 2)) THEN RAISE EXCEPTION 'Invalid cost price.'; END IF;
    IF p_hsn_code IS NOT NULL AND NOT pg_catalog.btrim(p_hsn_code) ~ '^[0-9]{4,8}$' THEN RAISE EXCEPTION 'HSN code must be 4 to 8 digits if provided.'; END IF;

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

    IF COALESCE(p_moq, 1) < 1 OR COALESCE(p_quantity_increment, 1) < 1 OR COALESCE(p_pieces_per_unit, 1) < 1 THEN
        RAISE EXCEPTION 'MOQ, increment, and pieces per unit must be at least 1.';
    END IF;
    IF COALESCE(p_moq, 1) > 100000 THEN
        RAISE EXCEPTION 'MOQ cannot exceed checkout limit of 100,000 units.';
    END IF;
    IF COALESCE(p_unit_of_sale, 'piece') NOT IN ('piece', 'pack', 'dozen', 'box', 'set') THEN
        RAISE EXCEPTION 'Invalid unit of sale.';
    END IF;

    PERFORM public.validate_product_variant_tiers(p_price, COALESCE(p_moq, 1), COALESCE(p_quantity_increment, 1), p_price_tiers);

    v_sku := public.generate_next_sku();

    INSERT INTO public.products (
        name, slug, category_id, description, price, compare_at_price, stock_quantity, is_active, sku, product_type, brand, material, country_of_origin, manufacturer_info
    ) VALUES (
        p_name, p_slug, p_category_id, p_description, p_price, p_compare_at_price, p_stock_quantity, p_is_active, v_sku, 'simple', p_brand, p_material, p_country_of_origin, p_manufacturer_info
    ) RETURNING id INTO v_product_id;

    INSERT INTO public.product_variants (
        product_id, sku, price, compare_at_price, stock_quantity, is_default, is_active, weight_g, length_cm, width_cm, height_cm, is_fragile, moq, quantity_increment, unit_of_sale, pieces_per_unit, mrp, hsn_code, gst_rate
    ) VALUES (
        v_product_id, v_sku, p_price, p_compare_at_price, p_stock_quantity, true, p_is_active, p_weight_g, p_length_cm, p_width_cm, p_height_cm, COALESCE(p_is_fragile, false), COALESCE(p_moq, 1), COALESCE(p_quantity_increment, 1), COALESCE(p_unit_of_sale, 'piece'), COALESCE(p_pieces_per_unit, 1), p_mrp, p_hsn_code, p_gst_rate
    ) RETURNING id INTO v_variant_id;

    INSERT INTO public.product_variant_costs (variant_id, cost_price) VALUES (v_variant_id, p_cost_price);

    IF p_price_tiers IS NOT NULL AND pg_catalog.jsonb_array_length(p_price_tiers) > 0 THEN
        FOR v_tier IN SELECT * FROM pg_catalog.jsonb_to_recordset(p_price_tiers) AS t(min_quantity NUMERIC, unit_price NUMERIC) LOOP
            INSERT INTO public.product_variant_price_tiers (variant_id, min_quantity, unit_price)
            VALUES (v_variant_id, v_tier.min_quantity::INTEGER, v_tier.unit_price);
        END LOOP;
    END IF;

    INSERT INTO public.inventory_movements (
        variant_id, movement_type, quantity, quantity_before, quantity_after, notes, created_by
    ) VALUES (
        v_variant_id, 'opening_stock', p_stock_quantity, 0, p_stock_quantity, 'Initial stock for new product', v_user_id
    ) RETURNING id INTO v_movement_id;

    RETURN pg_catalog.jsonb_build_object('success', true, 'product_id', v_product_id, 'variant_id', v_variant_id, 'sku', v_sku);
END;
$$;

REVOKE ALL ON FUNCTION public.create_simple_product_with_variant_v4(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, INTEGER, JSONB, NUMERIC, TEXT, NUMERIC, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_simple_product_with_variant_v4(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, INTEGER, JSONB, NUMERIC, TEXT, NUMERIC, NUMERIC) TO authenticated;

-- ============================================================
-- 4. NEW RPC: update_simple_product_and_variant_v4
-- ============================================================

CREATE OR REPLACE FUNCTION public.update_simple_product_and_variant_v4(
    p_product_id UUID, p_variant_id UUID, p_name TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC,
    p_is_active BOOLEAN, p_expected_stock INTEGER, p_target_stock INTEGER, p_stock_reason TEXT, p_brand TEXT, p_material TEXT,
    p_country_of_origin TEXT, p_manufacturer_info TEXT, p_weight_g NUMERIC, p_length_cm NUMERIC, p_width_cm NUMERIC, p_height_cm NUMERIC,
    p_is_fragile BOOLEAN, p_moq INTEGER, p_quantity_increment INTEGER, p_unit_of_sale TEXT, p_pieces_per_unit INTEGER, p_price_tiers JSONB,
    p_mrp NUMERIC, p_hsn_code TEXT, p_gst_rate NUMERIC, p_cost_price NUMERIC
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
    v_tier RECORD;
    v_moq INTEGER;
    v_quantity_increment INTEGER;
    v_unit_of_sale TEXT;
    v_pieces_per_unit INTEGER;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can update products.';
    END IF;

    -- Lock Product Row
    SELECT product_type INTO v_product_type FROM public.products WHERE id = p_product_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product not found: %', p_product_id; END IF;
    IF v_product_type = 'variable' THEN RAISE EXCEPTION 'Variable products cannot be edited via the simple product flow.'; END IF;

    IF (SELECT count(*) FROM public.product_variants WHERE product_id = p_product_id) <> 1 THEN
        RAISE EXCEPTION 'Simple product must have exactly one variant.';
    END IF;

    -- Lock Variant Row
    SELECT * INTO v_variant_record FROM public.product_variants WHERE id = p_variant_id AND product_id = p_product_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Variant not found: %', p_variant_id; END IF;
    IF NOT v_variant_record.is_default THEN RAISE EXCEPTION 'Target variant is not the default variant.'; END IF;

    IF p_is_active IS NULL OR p_price IS NULL OR p_price < 0 OR p_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_price <> pg_catalog.round(p_price, 2)
       OR (p_compare_at_price IS NOT NULL AND (p_compare_at_price < 0 OR p_compare_at_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_compare_at_price <> pg_catalog.round(p_compare_at_price, 2))) THEN
        RAISE EXCEPTION 'Invalid price or product status.';
    END IF;

    IF p_mrp IS NOT NULL AND (p_mrp < 0 OR p_mrp::text IN ('NaN', 'Infinity', '-Infinity') OR p_mrp <> pg_catalog.round(p_mrp, 2)) THEN RAISE EXCEPTION 'Invalid MRP.'; END IF;
    IF p_gst_rate IS NOT NULL AND (p_gst_rate < 0 OR p_gst_rate > 100 OR p_gst_rate::text IN ('NaN', 'Infinity', '-Infinity') OR p_gst_rate <> pg_catalog.round(p_gst_rate, 2)) THEN RAISE EXCEPTION 'Invalid GST rate.'; END IF;
    IF p_cost_price IS NOT NULL AND (p_cost_price < 0 OR p_cost_price::text IN ('NaN', 'Infinity', '-Infinity') OR p_cost_price <> pg_catalog.round(p_cost_price, 2)) THEN RAISE EXCEPTION 'Invalid cost price.'; END IF;
    IF p_hsn_code IS NOT NULL AND NOT pg_catalog.btrim(p_hsn_code) ~ '^[0-9]{4,8}$' THEN RAISE EXCEPTION 'HSN code must be 4 to 8 digits if provided.'; END IF;

    IF p_weight_g IS NOT NULL AND (p_weight_g <= 0 OR p_weight_g::text IN ('NaN', 'Infinity', '-Infinity')) THEN RAISE EXCEPTION 'Weight must be greater than 0 and finite.'; END IF;
    IF p_length_cm IS NOT NULL AND (p_length_cm <= 0 OR p_length_cm::text IN ('NaN', 'Infinity', '-Infinity') OR p_width_cm <= 0 OR p_width_cm::text IN ('NaN', 'Infinity', '-Infinity') OR p_height_cm <= 0 OR p_height_cm::text IN ('NaN', 'Infinity', '-Infinity')) THEN RAISE EXCEPTION 'Dimensions must be greater than 0 and finite.'; END IF;
    IF (p_length_cm IS NULL AND (p_width_cm IS NOT NULL OR p_height_cm IS NOT NULL)) OR (p_width_cm IS NULL AND (p_length_cm IS NOT NULL OR p_height_cm IS NOT NULL)) OR (p_height_cm IS NULL AND (p_length_cm IS NOT NULL OR p_width_cm IS NOT NULL)) THEN RAISE EXCEPTION 'All three dimensions (length, width, height) must be provided together, or none at all.'; END IF;

    IF p_moq IS NOT NULL THEN v_moq := p_moq; ELSE v_moq := v_variant_record.moq; END IF;
    IF p_quantity_increment IS NOT NULL THEN v_quantity_increment := p_quantity_increment; ELSE v_quantity_increment := v_variant_record.quantity_increment; END IF;
    IF p_unit_of_sale IS NOT NULL THEN v_unit_of_sale := p_unit_of_sale; ELSE v_unit_of_sale := v_variant_record.unit_of_sale; END IF;
    IF p_pieces_per_unit IS NOT NULL THEN v_pieces_per_unit := p_pieces_per_unit; ELSE v_pieces_per_unit := v_variant_record.pieces_per_unit; END IF;

    IF v_moq < 1 OR v_quantity_increment < 1 OR v_pieces_per_unit < 1 THEN RAISE EXCEPTION 'MOQ, increment, and pieces per unit must be at least 1.'; END IF;
    IF v_moq > 100000 THEN RAISE EXCEPTION 'MOQ cannot exceed checkout limit of 100,000 units.'; END IF;
    IF v_unit_of_sale NOT IN ('piece', 'pack', 'dozen', 'box', 'set') THEN RAISE EXCEPTION 'Invalid unit of sale.'; END IF;

    PERFORM public.check_selling_unit_change_allowed(p_variant_id, v_unit_of_sale, v_pieces_per_unit, p_weight_g, p_length_cm, p_width_cm, p_height_cm);

    IF p_price_tiers IS NOT NULL THEN
        PERFORM public.validate_product_variant_tiers(p_price, v_moq, v_quantity_increment, p_price_tiers);
    ELSE
        -- Revalidate existing tiers against new rules if needed
        DECLARE
            v_existing_tiers JSONB;
        BEGIN
            SELECT COALESCE(jsonb_agg(jsonb_build_object('min_quantity', min_quantity, 'unit_price', unit_price)), '[]'::jsonb)
            INTO v_existing_tiers FROM public.product_variant_price_tiers WHERE variant_id = p_variant_id;
            IF pg_catalog.jsonb_array_length(v_existing_tiers) > 0 THEN
                PERFORM public.validate_product_variant_tiers(p_price, v_moq, v_quantity_increment, v_existing_tiers);
            END IF;
        END;
    END IF;

    IF NOT p_is_active AND EXISTS (SELECT 1 FROM public.inventory_reservations r WHERE r.variant_id = p_variant_id AND r.status = 'active' AND r.expires_at > NOW()) THEN RAISE EXCEPTION 'Cannot deactivate a product with active reservations.'; END IF;
    IF (p_expected_stock IS NULL) <> (p_target_stock IS NULL) THEN RAISE EXCEPTION 'Expected stock and target stock must be supplied together.'; END IF;

    IF p_expected_stock IS NOT NULL AND p_target_stock IS NOT NULL THEN
        IF p_target_stock < 0 OR p_expected_stock < 0 THEN RAISE EXCEPTION 'Stock quantities cannot be negative.'; END IF;
        IF v_variant_record.stock_quantity <> p_expected_stock THEN RAISE EXCEPTION 'Stale stock edit: The physical stock changed since you opened this page. Please refresh and try again.'; END IF;

        v_diff := p_target_stock - v_variant_record.stock_quantity;
        IF v_diff <> 0 THEN
            IF pg_catalog.btrim(COALESCE(p_stock_reason, '')) = '' THEN RAISE EXCEPTION 'A reason must be provided when adjusting stock.'; END IF;
            SELECT COALESCE(SUM(quantity), 0) INTO v_reserved_stock FROM public.inventory_reservations WHERE variant_id = p_variant_id AND status = 'active' AND expires_at > NOW();
            IF p_target_stock < v_reserved_stock THEN RAISE EXCEPTION 'Cannot reduce stock below active reservations (%).', v_reserved_stock; END IF;
            IF NOT v_variant_record.is_active AND NOT p_is_active THEN RAISE EXCEPTION 'Cannot adjust stock for an inactive variant.'; END IF;

            IF v_diff > 0 THEN v_movement_type := 'adjustment_in'; ELSE v_movement_type := 'adjustment_out'; END IF;
            INSERT INTO public.inventory_movements (variant_id, movement_type, quantity, quantity_before, quantity_after, reference_type, notes, created_by) VALUES (p_variant_id, v_movement_type, v_diff, v_variant_record.stock_quantity, p_target_stock, 'manual_adjustment', p_stock_reason, v_user_id);
            UPDATE public.product_variants SET stock_quantity = p_target_stock WHERE id = p_variant_id;
        END IF;
    END IF;

    IF p_price_tiers IS NOT NULL THEN
        DELETE FROM public.product_variant_price_tiers WHERE variant_id = p_variant_id;
        IF pg_catalog.jsonb_array_length(p_price_tiers) > 0 THEN
            FOR v_tier IN SELECT * FROM pg_catalog.jsonb_to_recordset(p_price_tiers) AS t(min_quantity NUMERIC, unit_price NUMERIC) LOOP
                INSERT INTO public.product_variant_price_tiers (variant_id, min_quantity, unit_price) VALUES (p_variant_id, v_tier.min_quantity::INTEGER, v_tier.unit_price);
            END LOOP;
        END IF;
    END IF;

    UPDATE public.products SET name = p_name, category_id = p_category_id, description = p_description, price = p_price, compare_at_price = p_compare_at_price, is_active = p_is_active, stock_quantity = (SELECT v.stock_quantity FROM public.product_variants v WHERE v.id = p_variant_id), brand = p_brand, material = p_material, country_of_origin = p_country_of_origin, manufacturer_info = p_manufacturer_info, updated_at = NOW() WHERE id = p_product_id;
    UPDATE public.product_variants SET price = p_price, compare_at_price = p_compare_at_price, is_active = p_is_active, weight_g = p_weight_g, length_cm = p_length_cm, width_cm = p_width_cm, height_cm = p_height_cm, is_fragile = COALESCE(p_is_fragile, false), moq = v_moq, quantity_increment = v_quantity_increment, unit_of_sale = v_unit_of_sale, pieces_per_unit = v_pieces_per_unit, mrp = p_mrp, hsn_code = p_hsn_code, gst_rate = p_gst_rate, updated_at = NOW() WHERE id = p_variant_id;

    -- Update or clear cost price
    IF EXISTS (SELECT 1 FROM public.product_variant_costs WHERE variant_id = p_variant_id FOR UPDATE) THEN
        UPDATE public.product_variant_costs SET cost_price = p_cost_price WHERE variant_id = p_variant_id;
    ELSE
        INSERT INTO public.product_variant_costs (variant_id, cost_price) VALUES (p_variant_id, p_cost_price);
    END IF;

    RETURN pg_catalog.jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.update_simple_product_and_variant_v4(UUID, UUID, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, INTEGER, JSONB, NUMERIC, TEXT, NUMERIC, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_simple_product_and_variant_v4(UUID, UUID, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, INTEGER, JSONB, NUMERIC, TEXT, NUMERIC, NUMERIC) TO authenticated;
-- ============================================================
-- 5. NEW RPC: save_variable_product_v4
-- ============================================================

CREATE OR REPLACE FUNCTION public.save_variable_product_v4(
    p_product_id UUID, p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_is_active BOOLEAN,
    p_brand TEXT, p_material TEXT, p_country_of_origin TEXT, p_manufacturer_info TEXT, p_variants JSONB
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
    v_moq INTEGER;
    v_quantity_increment INTEGER;
    v_unit_of_sale TEXT;
    v_pieces_per_unit INTEGER;
    v_price_tiers JSONB;
    v_mrp NUMERIC;
    v_hsn_code TEXT;
    v_gst_rate NUMERIC;
    v_cost_price NUMERIC;

    v_tier RECORD;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN RAISE EXCEPTION 'Unauthorized: Only administrators can update products.'; END IF;
    IF p_is_active IS NULL THEN RAISE EXCEPTION 'Product status is required.'; END IF;
    IF pg_catalog.jsonb_typeof(p_variants) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Variants must be a JSON array.'; END IF;
    IF pg_catalog.jsonb_array_length(p_variants) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Provide between 1 and 100 variants.'; END IF;

    IF p_product_id IS NOT NULL THEN
        v_prod_id := p_product_id;
        SELECT product_type INTO v_product_type FROM public.products WHERE id = v_prod_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Product not found: %', v_prod_id; END IF;
        PERFORM 1 FROM public.product_variants v WHERE v.product_id = v_prod_id ORDER BY v.id FOR UPDATE;
        IF v_product_type = 'simple' THEN
            IF (SELECT count(*) FROM public.product_variants v WHERE v.product_id = v_prod_id) <> 1 THEN RAISE EXCEPTION 'Simple product must have exactly one variant.'; END IF;
            SELECT id INTO v_original_id FROM public.product_variants WHERE product_id = v_prod_id AND is_default;
            IF NOT FOUND THEN RAISE EXCEPTION 'Original default variant is missing.'; END IF;
        END IF;
    END IF;

    FOR v_variant IN SELECT value FROM pg_catalog.jsonb_array_elements(p_variants) LOOP
        IF pg_catalog.jsonb_typeof(v_variant) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Each variant must be an object.'; END IF;
        IF pg_catalog.jsonb_typeof(v_variant->'attributes') IS DISTINCT FROM 'object' OR v_variant->'attributes' = '{}'::jsonb THEN RAISE EXCEPTION 'Variant attributes must be a nonempty object.'; END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(v_variant->'attributes') a WHERE a.key = '' OR a.key ~ '^[[:space:]]|[[:space:]]$' OR pg_catalog.jsonb_typeof(a.value) IS DISTINCT FROM 'string' OR (a.value #>> '{}') = '' OR (a.value #>> '{}') ~ '^[[:space:]]|[[:space:]]$') THEN RAISE EXCEPTION 'Attribute names and values must be trimmed, nonblank strings.'; END IF;
        BEGIN PERFORM public.canonicalize_attributes(v_variant->'attributes'); EXCEPTION WHEN SQLSTATE '22023' THEN RAISE EXCEPTION 'Invalid attributes: %', SQLERRM; END;
        IF pg_catalog.jsonb_typeof(v_variant->'is_default') IS DISTINCT FROM 'boolean' OR pg_catalog.jsonb_typeof(v_variant->'is_active') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Variant default and active flags must be booleans.'; END IF;
        IF (v_variant ? 'is_fragile') AND pg_catalog.jsonb_typeof(v_variant->'is_fragile') NOT IN ('boolean', 'null') THEN RAISE EXCEPTION 'Variant is_fragile flag must be boolean.'; END IF;

        
        IF (v_variant ? 'mrp' AND pg_catalog.jsonb_typeof(v_variant->'mrp') NOT IN ('number', 'null'))
           OR (v_variant ? 'hsn_code' AND pg_catalog.jsonb_typeof(v_variant->'hsn_code') NOT IN ('string', 'null'))
           OR (v_variant ? 'gst_rate' AND pg_catalog.jsonb_typeof(v_variant->'gst_rate') NOT IN ('number', 'null'))
           OR (v_variant ? 'cost_price' AND pg_catalog.jsonb_typeof(v_variant->'cost_price') NOT IN ('number', 'null')) THEN
            RAISE EXCEPTION 'Pricing and tax fields must have valid JSON types.';
        END IF;
        IF (v_variant ? 'moq' AND pg_catalog.jsonb_typeof(v_variant->'moq') IS DISTINCT FROM 'number')
           OR (v_variant ? 'quantity_increment' AND pg_catalog.jsonb_typeof(v_variant->'quantity_increment') IS DISTINCT FROM 'number')
           OR (v_variant ? 'pieces_per_unit' AND pg_catalog.jsonb_typeof(v_variant->'pieces_per_unit') IS DISTINCT FROM 'number')
           OR (v_variant ? 'unit_of_sale' AND pg_catalog.jsonb_typeof(v_variant->'unit_of_sale') IS DISTINCT FROM 'string') THEN
            RAISE EXCEPTION 'Wholesale fields must have valid non-null JSON types.';
        END IF;

        v_is_default := (v_variant->>'is_default')::BOOLEAN;
        v_is_active_var := (v_variant->>'is_active')::BOOLEAN;
        IF v_is_default THEN v_default_count := v_default_count + 1; IF p_is_active AND NOT v_is_active_var THEN RAISE EXCEPTION 'Default variant must be active if product is active.'; END IF; END IF;
        IF v_is_active_var THEN
            SELECT array_agg(k ORDER BY k) INTO v_keys FROM pg_catalog.jsonb_object_keys(v_variant->'attributes') AS keys(k);
            IF v_active_keys IS NULL THEN v_active_keys := v_keys; ELSIF v_active_keys IS DISTINCT FROM v_keys THEN RAISE EXCEPTION 'All active variants must use the same attribute dimensions.'; END IF;
        END IF;

        v_price := (v_variant->>'price')::NUMERIC;
        v_compare := (v_variant->>'compare_at_price')::NUMERIC;
        IF v_price IS NULL OR v_price < 0 OR v_price::text IN ('NaN', 'Infinity', '-Infinity') OR v_price <> pg_catalog.round(v_price, 2) OR (v_compare IS NOT NULL AND (v_compare < 0 OR v_compare::text IN ('NaN', 'Infinity', '-Infinity') OR v_compare <> pg_catalog.round(v_compare, 2))) THEN RAISE EXCEPTION 'Invalid variant price.'; END IF;
        v_weight_g := (v_variant->>'weight_g')::NUMERIC; v_length_cm := (v_variant->>'length_cm')::NUMERIC; v_width_cm := (v_variant->>'width_cm')::NUMERIC; v_height_cm := (v_variant->>'height_cm')::NUMERIC;
        IF v_weight_g IS NOT NULL AND (v_weight_g <= 0 OR v_weight_g::text IN ('NaN', 'Infinity', '-Infinity')) THEN RAISE EXCEPTION 'Weight must be greater than 0 and finite.'; END IF;
        IF v_length_cm IS NOT NULL AND (v_length_cm <= 0 OR v_length_cm::text IN ('NaN', 'Infinity', '-Infinity') OR v_width_cm <= 0 OR v_width_cm::text IN ('NaN', 'Infinity', '-Infinity') OR v_height_cm <= 0 OR v_height_cm::text IN ('NaN', 'Infinity', '-Infinity')) THEN RAISE EXCEPTION 'Dimensions must be greater than 0 and finite.'; END IF;
        IF (v_length_cm IS NULL AND (v_width_cm IS NOT NULL OR v_height_cm IS NOT NULL)) OR (v_width_cm IS NULL AND (v_length_cm IS NOT NULL OR v_height_cm IS NOT NULL)) OR (v_height_cm IS NULL AND (v_length_cm IS NOT NULL OR v_width_cm IS NOT NULL)) THEN RAISE EXCEPTION 'All three dimensions (length, width, height) must be provided together, or none at all.'; END IF;

        v_var_id := NULLIF(v_variant->>'id', '')::UUID;
        v_target := (v_variant->>'target_stock')::INTEGER;
        v_expected := (v_variant->>'expected_stock')::INTEGER;
        IF v_target < 0 OR v_expected < 0 THEN RAISE EXCEPTION 'Stock cannot be negative.'; END IF;

        IF v_var_id IS NULL THEN
            IF v_target IS NULL THEN RAISE EXCEPTION 'New variants require an explicit opening stock quantity.'; END IF;
            v_moq := COALESCE((v_variant->>'moq')::INTEGER, 1);
            v_quantity_increment := COALESCE((v_variant->>'quantity_increment')::INTEGER, 1);
            v_unit_of_sale := COALESCE(v_variant->>'unit_of_sale', 'piece');
            v_pieces_per_unit := COALESCE((v_variant->>'pieces_per_unit')::INTEGER, 1);
            IF v_moq < 1 OR v_quantity_increment < 1 OR v_pieces_per_unit < 1 THEN RAISE EXCEPTION 'MOQ, increment, and pieces per unit must be at least 1.'; END IF;
            IF v_moq > 100000 THEN RAISE EXCEPTION 'MOQ cannot exceed checkout limit of 100,000 units.'; END IF;
            IF v_unit_of_sale NOT IN ('piece', 'pack', 'dozen', 'box', 'set') THEN RAISE EXCEPTION 'Invalid unit of sale.'; END IF;
            v_price_tiers := v_variant->'price_tiers';
            PERFORM public.validate_product_variant_tiers(v_price, v_moq, v_quantity_increment, v_price_tiers);
        ELSE
            IF p_product_id IS NULL THEN RAISE EXCEPTION 'New products cannot reference existing variants.'; END IF;
            IF v_var_id = ANY(v_seen_ids) THEN RAISE EXCEPTION 'Duplicate variant ID: %', v_var_id; END IF;
            v_seen_ids := pg_catalog.array_append(v_seen_ids, v_var_id);
            SELECT v.*, c.cost_price INTO v_existing_variant 
            FROM public.product_variants v 
            LEFT JOIN public.product_variant_costs c ON c.variant_id = v.id 
            WHERE v.id = v_var_id AND v.product_id = v_prod_id;
            IF NOT FOUND THEN RAISE EXCEPTION 'Variant % does not belong to product %.', v_var_id, v_prod_id; END IF;
            IF (v_target IS NULL) <> (v_expected IS NULL) THEN RAISE EXCEPTION 'Expected and target stock must be supplied together.'; END IF;
            IF v_expected IS NOT NULL AND v_expected <> v_existing_variant.stock_quantity THEN RAISE EXCEPTION 'Stale stock edit for variant %. Refresh and try again.', v_var_id; END IF;
            IF v_product_type = 'variable' AND public.canonicalize_attributes(v_existing_variant.attributes) IS DISTINCT FROM public.canonicalize_attributes(v_variant->'attributes') THEN RAISE EXCEPTION 'Existing variant attributes cannot be reassigned. Preserve the variant or create a new combination.'; END IF;
            SELECT COALESCE(sum(r.quantity), 0) INTO v_reserved FROM public.inventory_reservations r WHERE r.variant_id = v_var_id AND r.status = 'active' AND r.expires_at > NOW();
            IF v_reserved > 0 AND (NOT p_is_active OR NOT v_is_active_var OR public.canonicalize_attributes(v_existing_variant.attributes) IS DISTINCT FROM public.canonicalize_attributes(v_variant->'attributes')) THEN RAISE EXCEPTION 'Cannot deactivate or reassign a variant with active reservations.'; END IF;
            IF v_product_type = 'simple' AND v_var_id = v_original_id THEN
                IF COALESCE(v_target, v_existing_variant.stock_quantity) <> v_existing_variant.stock_quantity THEN RAISE EXCEPTION 'Preserve original stock during conversion. Adjust it separately if needed.'; END IF;
                IF p_is_active AND v_existing_variant.stock_quantity > 0 AND NOT v_is_active_var THEN RAISE EXCEPTION 'Keep the original stocked variant active during conversion.'; END IF;
            END IF;
            IF v_target IS NOT NULL AND v_target <> v_existing_variant.stock_quantity THEN
                IF pg_catalog.btrim(COALESCE(v_variant->>'stock_reason', '')) = '' THEN RAISE EXCEPTION 'A reason is required for stock adjustments.'; END IF;
                IF NOT v_existing_variant.is_active AND NOT v_is_active_var THEN RAISE EXCEPTION 'Cannot adjust stock for an inactive variant.'; END IF;
                IF v_target < v_reserved THEN RAISE EXCEPTION 'Cannot reduce stock below active reservations.'; END IF;
            END IF;


            IF v_variant ? 'weight_g' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'weight_g') = 'null' THEN v_weight_g := NULL;
                ELSE v_weight_g := (v_variant->>'weight_g')::NUMERIC; END IF;
            ELSE v_weight_g := v_existing_variant.weight_g; END IF;

            IF v_variant ? 'length_cm' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'length_cm') = 'null' THEN v_length_cm := NULL;
                ELSE v_length_cm := (v_variant->>'length_cm')::NUMERIC; END IF;
            ELSE v_length_cm := v_existing_variant.length_cm; END IF;

            IF v_variant ? 'width_cm' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'width_cm') = 'null' THEN v_width_cm := NULL;
                ELSE v_width_cm := (v_variant->>'width_cm')::NUMERIC; END IF;
            ELSE v_width_cm := v_existing_variant.width_cm; END IF;

            IF v_variant ? 'height_cm' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'height_cm') = 'null' THEN v_height_cm := NULL;
                ELSE v_height_cm := (v_variant->>'height_cm')::NUMERIC; END IF;
            ELSE v_height_cm := v_existing_variant.height_cm; END IF;

            IF v_variant ? 'is_fragile' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'is_fragile') = 'null' THEN v_is_fragile := false;
                ELSE v_is_fragile := (v_variant->>'is_fragile')::BOOLEAN; END IF;
            ELSE v_is_fragile := v_existing_variant.is_fragile; END IF;

            
            IF v_variant ? 'mrp' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'mrp') = 'null' THEN v_mrp := NULL;
                ELSE v_mrp := (v_variant->>'mrp')::NUMERIC; END IF;
            ELSE v_mrp := v_existing_variant.mrp; END IF;
            IF v_mrp IS NOT NULL AND (v_mrp < 0 OR v_mrp::text IN ('NaN', 'Infinity', '-Infinity') OR v_mrp <> pg_catalog.round(v_mrp, 2)) THEN RAISE EXCEPTION 'Invalid MRP.'; END IF;

            IF v_variant ? 'hsn_code' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'hsn_code') = 'null' THEN v_hsn_code := NULL;
                ELSE v_hsn_code := v_variant->>'hsn_code'; END IF;
            ELSE v_hsn_code := v_existing_variant.hsn_code; END IF;
            IF v_hsn_code IS NOT NULL AND NOT pg_catalog.btrim(v_hsn_code) ~ '^[0-9]{4,8}$' THEN RAISE EXCEPTION 'HSN code must be 4 to 8 digits if provided.'; END IF;

            IF v_variant ? 'gst_rate' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'gst_rate') = 'null' THEN v_gst_rate := NULL;
                ELSE v_gst_rate := (v_variant->>'gst_rate')::NUMERIC; END IF;
            ELSE v_gst_rate := v_existing_variant.gst_rate; END IF;
            IF v_gst_rate IS NOT NULL AND (v_gst_rate < 0 OR v_gst_rate > 100 OR v_gst_rate::text IN ('NaN', 'Infinity', '-Infinity') OR v_gst_rate <> pg_catalog.round(v_gst_rate, 2)) THEN RAISE EXCEPTION 'Invalid GST rate.'; END IF;

            IF v_variant ? 'cost_price' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'cost_price') = 'null' THEN v_cost_price := NULL;
                ELSE v_cost_price := (v_variant->>'cost_price')::NUMERIC; END IF;
            ELSE v_cost_price := v_existing_variant.cost_price; END IF;
            IF v_cost_price IS NOT NULL AND (v_cost_price < 0 OR v_cost_price::text IN ('NaN', 'Infinity', '-Infinity') OR v_cost_price <> pg_catalog.round(v_cost_price, 2)) THEN RAISE EXCEPTION 'Invalid cost price.'; END IF;

            IF v_variant ? 'moq' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'moq') = 'null' THEN RAISE EXCEPTION 'MOQ cannot be null.'; END IF;
                IF pg_catalog.jsonb_typeof(v_variant->'moq') <> 'number' THEN RAISE EXCEPTION 'MOQ must be a number.'; END IF;
                v_moq := (v_variant->>'moq')::INTEGER;
            ELSE
                v_moq := v_existing_variant.moq;
            END IF;
            IF v_variant ? 'quantity_increment' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'quantity_increment') = 'null' THEN RAISE EXCEPTION 'Quantity increment cannot be null.'; END IF;
                IF pg_catalog.jsonb_typeof(v_variant->'quantity_increment') <> 'number' THEN RAISE EXCEPTION 'Quantity increment must be a number.'; END IF;
                v_quantity_increment := (v_variant->>'quantity_increment')::INTEGER;
            ELSE
                v_quantity_increment := v_existing_variant.quantity_increment;
            END IF;
            IF v_variant ? 'unit_of_sale' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'unit_of_sale') = 'null' THEN RAISE EXCEPTION 'Unit of sale cannot be null.'; END IF;
                IF pg_catalog.jsonb_typeof(v_variant->'unit_of_sale') <> 'string' THEN RAISE EXCEPTION 'Unit of sale must be a string.'; END IF;
                v_unit_of_sale := v_variant->>'unit_of_sale';
            ELSE
                v_unit_of_sale := v_existing_variant.unit_of_sale;
            END IF;
            IF v_variant ? 'pieces_per_unit' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'pieces_per_unit') = 'null' THEN RAISE EXCEPTION 'Pieces per unit cannot be null.'; END IF;
                IF pg_catalog.jsonb_typeof(v_variant->'pieces_per_unit') <> 'number' THEN RAISE EXCEPTION 'Pieces per unit must be a number.'; END IF;
                v_pieces_per_unit := (v_variant->>'pieces_per_unit')::INTEGER;
            ELSE
                v_pieces_per_unit := v_existing_variant.pieces_per_unit;
            END IF;

            IF v_moq < 1 OR v_quantity_increment < 1 OR v_pieces_per_unit < 1 THEN RAISE EXCEPTION 'MOQ, increment, and pieces per unit must be at least 1.'; END IF;
            IF v_moq > 100000 THEN RAISE EXCEPTION 'MOQ cannot exceed checkout limit of 100,000 units.'; END IF;
            IF v_unit_of_sale NOT IN ('piece', 'pack', 'dozen', 'box', 'set') THEN RAISE EXCEPTION 'Invalid unit of sale.'; END IF;
            PERFORM public.check_selling_unit_change_allowed(v_var_id, v_unit_of_sale, v_pieces_per_unit, v_weight_g, v_length_cm, v_width_cm, v_height_cm);

            IF v_variant ? 'price_tiers' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'price_tiers') = 'null' THEN RAISE EXCEPTION 'Price tiers cannot be null.'; END IF;
                IF pg_catalog.jsonb_typeof(v_variant->'price_tiers') <> 'array' THEN RAISE EXCEPTION 'Price tiers must be an array.'; END IF;
                v_price_tiers := v_variant->'price_tiers';
                IF pg_catalog.jsonb_array_length(v_price_tiers) > 0 THEN
                    PERFORM public.validate_product_variant_tiers(v_price, v_moq, v_quantity_increment, v_price_tiers);
                END IF;
            ELSE
                DECLARE
                    v_existing_tiers JSONB;
                BEGIN
                    SELECT COALESCE(jsonb_agg(jsonb_build_object('min_quantity', min_quantity, 'unit_price', unit_price)), '[]'::jsonb) INTO v_existing_tiers FROM public.product_variant_price_tiers WHERE variant_id = v_var_id;
                    IF pg_catalog.jsonb_array_length(v_existing_tiers) > 0 THEN PERFORM public.validate_product_variant_tiers(v_price, v_moq, v_quantity_increment, v_existing_tiers); END IF;
                END;
            END IF;
        END IF;
    END LOOP;
    IF v_default_count <> 1 THEN RAISE EXCEPTION 'Exactly one default variant is required.'; END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_variants) j(value) WHERE (j.value->>'is_active')::BOOLEAN GROUP BY public.canonicalize_attributes(j.value->'attributes') HAVING count(*) > 1) THEN RAISE EXCEPTION 'Duplicate active attribute combinations.'; END IF;

    IF p_product_id IS NOT NULL THEN
        IF v_product_type = 'simple' AND NOT (v_original_id = ANY(v_seen_ids)) THEN RAISE EXCEPTION 'Map the original variant to a combination before converting to variable.'; END IF;
        FOR v_omitted IN SELECT id, stock_quantity FROM public.product_variants WHERE product_id = v_prod_id AND NOT (id = ANY(v_seen_ids)) LOOP
            IF v_omitted.stock_quantity > 0 OR EXISTS (SELECT 1 FROM public.inventory_reservations r WHERE r.variant_id = v_omitted.id AND r.status = 'active' AND r.expires_at > NOW()) THEN RAISE EXCEPTION 'Include stocked or reserved variant % in the editor; it cannot be omitted.', v_omitted.id; END IF;
        END LOOP;
    END IF;

    IF p_product_id IS NULL THEN
        INSERT INTO public.products (name, slug, category_id, description, is_active, sku, product_type, price, stock_quantity, brand, material, country_of_origin, manufacturer_info) VALUES (p_name, p_slug, p_category_id, p_description, p_is_active, public.generate_next_sku(), 'variable', 0, 0, p_brand, p_material, p_country_of_origin, p_manufacturer_info) RETURNING id INTO v_prod_id;
    ELSE
        UPDATE public.products SET name = p_name, category_id = p_category_id, description = p_description, is_active = p_is_active, product_type = 'variable', brand = p_brand, material = p_material, country_of_origin = p_country_of_origin, manufacturer_info = p_manufacturer_info, updated_at = NOW() WHERE id = v_prod_id;
        UPDATE public.product_variants SET is_default = false, is_active = false WHERE product_id = v_prod_id;
    END IF;

    FOR v_variant IN SELECT value FROM pg_catalog.jsonb_array_elements(p_variants) ORDER BY NULLIF(value->>'id', '')::UUID NULLS LAST LOOP
        v_var_id := NULLIF(v_variant->>'id', '')::UUID;
        v_target := (v_variant->>'target_stock')::INTEGER;
        v_price := (v_variant->>'price')::NUMERIC;
        v_compare := (v_variant->>'compare_at_price')::NUMERIC;
        v_is_default := (v_variant->>'is_default')::BOOLEAN;
        v_is_active_var := (v_variant->>'is_active')::BOOLEAN;

        IF v_var_id IS NULL THEN
            v_weight_g := (v_variant->>'weight_g')::NUMERIC; v_length_cm := (v_variant->>'length_cm')::NUMERIC; v_width_cm := (v_variant->>'width_cm')::NUMERIC; v_height_cm := (v_variant->>'height_cm')::NUMERIC; v_is_fragile := COALESCE((v_variant->>'is_fragile')::BOOLEAN, false);
            v_moq := COALESCE((v_variant->>'moq')::INTEGER, 1); v_quantity_increment := COALESCE((v_variant->>'quantity_increment')::INTEGER, 1); v_unit_of_sale := COALESCE(v_variant->>'unit_of_sale', 'piece'); v_pieces_per_unit := COALESCE((v_variant->>'pieces_per_unit')::INTEGER, 1);

            
            v_mrp := (v_variant->>'mrp')::NUMERIC;
            v_hsn_code := v_variant->>'hsn_code';
            v_gst_rate := (v_variant->>'gst_rate')::NUMERIC;
            v_cost_price := (v_variant->>'cost_price')::NUMERIC;
            IF v_mrp IS NOT NULL AND (v_mrp < 0 OR v_mrp::text IN ('NaN', 'Infinity', '-Infinity') OR v_mrp <> pg_catalog.round(v_mrp, 2)) THEN RAISE EXCEPTION 'Invalid MRP.'; END IF;
            IF v_hsn_code IS NOT NULL AND NOT pg_catalog.btrim(v_hsn_code) ~ '^[0-9]{4,8}$' THEN RAISE EXCEPTION 'HSN code must be 4 to 8 digits if provided.'; END IF;
            IF v_gst_rate IS NOT NULL AND (v_gst_rate < 0 OR v_gst_rate > 100 OR v_gst_rate::text IN ('NaN', 'Infinity', '-Infinity') OR v_gst_rate <> pg_catalog.round(v_gst_rate, 2)) THEN RAISE EXCEPTION 'Invalid GST rate.'; END IF;
            IF v_cost_price IS NOT NULL AND (v_cost_price < 0 OR v_cost_price::text IN ('NaN', 'Infinity', '-Infinity') OR v_cost_price <> pg_catalog.round(v_cost_price, 2)) THEN RAISE EXCEPTION 'Invalid cost price.'; END IF;
INSERT INTO public.product_variants (product_id, sku, attributes, price, compare_at_price, stock_quantity, is_default, is_active, weight_g, length_cm, width_cm, height_cm, is_fragile, moq, quantity_increment, unit_of_sale, pieces_per_unit, mrp, hsn_code, gst_rate) VALUES (v_prod_id, public.generate_next_sku(), v_variant->'attributes', v_price, v_compare, v_target, v_is_default, v_is_active_var, v_weight_g, v_length_cm, v_width_cm, v_height_cm, v_is_fragile, v_moq, v_quantity_increment, v_unit_of_sale, v_pieces_per_unit, v_mrp, v_hsn_code, v_gst_rate) RETURNING id INTO v_var_id;
            INSERT INTO public.product_variant_costs (variant_id, cost_price) VALUES (v_var_id, v_cost_price);
            INSERT INTO public.inventory_movements (variant_id, movement_type, quantity, quantity_before, quantity_after, notes, created_by) VALUES (v_var_id, 'opening_stock', v_target, 0, v_target, 'Initial stock for new variant', v_user_id);

            v_price_tiers := v_variant->'price_tiers';
            IF v_price_tiers IS NOT NULL AND pg_catalog.jsonb_array_length(v_price_tiers) > 0 THEN
                FOR v_tier IN SELECT * FROM pg_catalog.jsonb_to_recordset(v_price_tiers) AS t(min_quantity NUMERIC, unit_price NUMERIC) LOOP
                    INSERT INTO public.product_variant_price_tiers (variant_id, min_quantity, unit_price) VALUES (v_var_id, v_tier.min_quantity::INTEGER, v_tier.unit_price);
                END LOOP;
            END IF;
        ELSE
            SELECT v.*, c.cost_price INTO v_existing_variant 
            FROM public.product_variants v 
            LEFT JOIN public.product_variant_costs c ON c.variant_id = v.id 
            WHERE v.id = v_var_id AND v.product_id = v_prod_id;

            IF v_variant ? 'weight_g' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'weight_g') = 'null' THEN v_weight_g := NULL;
                ELSE v_weight_g := (v_variant->>'weight_g')::NUMERIC; END IF;
            ELSE v_weight_g := v_existing_variant.weight_g; END IF;

            IF v_variant ? 'length_cm' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'length_cm') = 'null' THEN v_length_cm := NULL;
                ELSE v_length_cm := (v_variant->>'length_cm')::NUMERIC; END IF;
            ELSE v_length_cm := v_existing_variant.length_cm; END IF;

            IF v_variant ? 'width_cm' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'width_cm') = 'null' THEN v_width_cm := NULL;
                ELSE v_width_cm := (v_variant->>'width_cm')::NUMERIC; END IF;
            ELSE v_width_cm := v_existing_variant.width_cm; END IF;

            IF v_variant ? 'height_cm' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'height_cm') = 'null' THEN v_height_cm := NULL;
                ELSE v_height_cm := (v_variant->>'height_cm')::NUMERIC; END IF;
            ELSE v_height_cm := v_existing_variant.height_cm; END IF;

            IF v_variant ? 'is_fragile' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'is_fragile') = 'null' THEN v_is_fragile := false;
                ELSE v_is_fragile := (v_variant->>'is_fragile')::BOOLEAN; END IF;
            ELSE v_is_fragile := v_existing_variant.is_fragile; END IF;


            
            IF v_variant ? 'mrp' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'mrp') = 'null' THEN v_mrp := NULL;
                ELSE v_mrp := (v_variant->>'mrp')::NUMERIC; END IF;
            ELSE v_mrp := v_existing_variant.mrp; END IF;
            IF v_mrp IS NOT NULL AND (v_mrp < 0 OR v_mrp::text IN ('NaN', 'Infinity', '-Infinity') OR v_mrp <> pg_catalog.round(v_mrp, 2)) THEN RAISE EXCEPTION 'Invalid MRP.'; END IF;

            IF v_variant ? 'hsn_code' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'hsn_code') = 'null' THEN v_hsn_code := NULL;
                ELSE v_hsn_code := v_variant->>'hsn_code'; END IF;
            ELSE v_hsn_code := v_existing_variant.hsn_code; END IF;
            IF v_hsn_code IS NOT NULL AND NOT pg_catalog.btrim(v_hsn_code) ~ '^[0-9]{4,8}$' THEN RAISE EXCEPTION 'HSN code must be 4 to 8 digits if provided.'; END IF;

            IF v_variant ? 'gst_rate' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'gst_rate') = 'null' THEN v_gst_rate := NULL;
                ELSE v_gst_rate := (v_variant->>'gst_rate')::NUMERIC; END IF;
            ELSE v_gst_rate := v_existing_variant.gst_rate; END IF;
            IF v_gst_rate IS NOT NULL AND (v_gst_rate < 0 OR v_gst_rate > 100 OR v_gst_rate::text IN ('NaN', 'Infinity', '-Infinity') OR v_gst_rate <> pg_catalog.round(v_gst_rate, 2)) THEN RAISE EXCEPTION 'Invalid GST rate.'; END IF;

            IF v_variant ? 'cost_price' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'cost_price') = 'null' THEN v_cost_price := NULL;
                ELSE v_cost_price := (v_variant->>'cost_price')::NUMERIC; END IF;
            ELSE v_cost_price := v_existing_variant.cost_price; END IF;
            IF v_cost_price IS NOT NULL AND (v_cost_price < 0 OR v_cost_price::text IN ('NaN', 'Infinity', '-Infinity') OR v_cost_price <> pg_catalog.round(v_cost_price, 2)) THEN RAISE EXCEPTION 'Invalid cost price.'; END IF;

            IF v_variant ? 'moq' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'moq') = 'null' THEN RAISE EXCEPTION 'MOQ cannot be null.'; END IF;
                IF pg_catalog.jsonb_typeof(v_variant->'moq') <> 'number' THEN RAISE EXCEPTION 'MOQ must be a number.'; END IF;
                v_moq := (v_variant->>'moq')::INTEGER;
            ELSE
                v_moq := v_existing_variant.moq;
            END IF;
            IF v_variant ? 'quantity_increment' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'quantity_increment') = 'null' THEN RAISE EXCEPTION 'Quantity increment cannot be null.'; END IF;
                IF pg_catalog.jsonb_typeof(v_variant->'quantity_increment') <> 'number' THEN RAISE EXCEPTION 'Quantity increment must be a number.'; END IF;
                v_quantity_increment := (v_variant->>'quantity_increment')::INTEGER;
            ELSE
                v_quantity_increment := v_existing_variant.quantity_increment;
            END IF;
            IF v_variant ? 'unit_of_sale' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'unit_of_sale') = 'null' THEN RAISE EXCEPTION 'Unit of sale cannot be null.'; END IF;
                IF pg_catalog.jsonb_typeof(v_variant->'unit_of_sale') <> 'string' THEN RAISE EXCEPTION 'Unit of sale must be a string.'; END IF;
                v_unit_of_sale := v_variant->>'unit_of_sale';
            ELSE
                v_unit_of_sale := v_existing_variant.unit_of_sale;
            END IF;
            IF v_variant ? 'pieces_per_unit' THEN
                IF pg_catalog.jsonb_typeof(v_variant->'pieces_per_unit') = 'null' THEN RAISE EXCEPTION 'Pieces per unit cannot be null.'; END IF;
                IF pg_catalog.jsonb_typeof(v_variant->'pieces_per_unit') <> 'number' THEN RAISE EXCEPTION 'Pieces per unit must be a number.'; END IF;
                v_pieces_per_unit := (v_variant->>'pieces_per_unit')::INTEGER;
            ELSE
                v_pieces_per_unit := v_existing_variant.pieces_per_unit;
            END IF;

            v_target := COALESCE(v_target, v_existing_variant.stock_quantity);
            v_diff := v_target - v_existing_variant.stock_quantity;
            IF v_diff <> 0 THEN
                INSERT INTO public.inventory_movements (variant_id, movement_type, quantity, quantity_before, quantity_after, reference_type, notes, created_by) VALUES (v_var_id, CASE WHEN v_diff > 0 THEN 'adjustment_in' ELSE 'adjustment_out' END, v_diff, v_existing_variant.stock_quantity, v_target, 'manual_adjustment', v_variant->>'stock_reason', v_user_id);
            END IF;

            UPDATE public.product_variants SET attributes = v_variant->'attributes', is_default = v_is_default, is_active = v_is_active_var, price = v_price, compare_at_price = v_compare, stock_quantity = v_target, weight_g = v_weight_g, length_cm = v_length_cm, width_cm = v_width_cm, height_cm = v_height_cm, is_fragile = v_is_fragile, moq = v_moq, quantity_increment = v_quantity_increment, unit_of_sale = v_unit_of_sale, pieces_per_unit = v_pieces_per_unit, mrp = v_mrp, hsn_code = v_hsn_code, gst_rate = v_gst_rate, updated_at = NOW() WHERE id = v_var_id AND product_id = v_prod_id;
            IF EXISTS (SELECT 1 FROM public.product_variant_costs WHERE variant_id = v_var_id FOR UPDATE) THEN
                UPDATE public.product_variant_costs SET cost_price = v_cost_price WHERE variant_id = v_var_id;
            ELSE
                INSERT INTO public.product_variant_costs (variant_id, cost_price) VALUES (v_var_id, v_cost_price);
            END IF;

            IF v_variant ? 'price_tiers' THEN
                DELETE FROM public.product_variant_price_tiers WHERE variant_id = v_var_id;
                v_price_tiers := v_variant->'price_tiers';
                IF pg_catalog.jsonb_typeof(v_price_tiers) = 'array' AND pg_catalog.jsonb_array_length(v_price_tiers) > 0 THEN
                    FOR v_tier IN SELECT * FROM pg_catalog.jsonb_to_recordset(v_price_tiers) AS t(min_quantity NUMERIC, unit_price NUMERIC) LOOP
                        INSERT INTO public.product_variant_price_tiers (variant_id, min_quantity, unit_price) VALUES (v_var_id, v_tier.min_quantity::INTEGER, v_tier.unit_price);
                    END LOOP;
                END IF;
            END IF;
        END IF;
    END LOOP;

    IF (SELECT count(*) FROM public.product_variants WHERE product_id = v_prod_id AND is_default) <> 1 THEN RAISE EXCEPTION 'A single default variant must be maintained.'; END IF;

    UPDATE public.products p SET price = v.price, compare_at_price = v.compare_at_price, stock_quantity = v.stock_quantity, updated_at = NOW() FROM public.product_variants v WHERE p.id = v_prod_id AND v.product_id = p.id AND v.is_default;
    IF EXISTS (SELECT 1 FROM public.products p JOIN public.product_variants v ON v.product_id = p.id AND v.is_default WHERE p.id = v_prod_id AND (p.price IS DISTINCT FROM v.price OR p.compare_at_price IS DISTINCT FROM v.compare_at_price OR p.stock_quantity IS DISTINCT FROM v.stock_quantity)) THEN RAISE EXCEPTION 'Default variant values exceed legacy parent column precision.'; END IF;

    RETURN pg_catalog.jsonb_build_object('success', true, 'product_id', v_prod_id);
END;
$$;

REVOKE ALL ON FUNCTION public.save_variable_product_v4(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_variable_product_v4(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, JSONB) TO authenticated;

-- ============================================================
-- 6. LEGACY WRAPPERS
-- ============================================================

CREATE OR REPLACE FUNCTION public.create_simple_product_with_variant_v3(
    p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC,
    p_stock_quantity INTEGER, p_is_active BOOLEAN, p_brand TEXT, p_material TEXT, p_country_of_origin TEXT,
    p_manufacturer_info TEXT, p_weight_g NUMERIC, p_length_cm NUMERIC, p_width_cm NUMERIC, p_height_cm NUMERIC,
    p_is_fragile BOOLEAN, p_moq INTEGER, p_quantity_increment INTEGER, p_unit_of_sale TEXT, p_pieces_per_unit INTEGER,
    p_price_tiers JSONB
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    RETURN public.create_simple_product_with_variant_v4(
        p_name, p_slug, p_category_id, p_description, p_price, p_compare_at_price, p_stock_quantity, p_is_active, p_brand, p_material, p_country_of_origin, p_manufacturer_info, p_weight_g, p_length_cm, p_width_cm, p_height_cm, p_is_fragile, p_moq, p_quantity_increment, p_unit_of_sale, p_pieces_per_unit, p_price_tiers,
        NULL, NULL, NULL, NULL
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_simple_product_and_variant_v3(
    p_product_id UUID, p_variant_id UUID, p_name TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC,
    p_is_active BOOLEAN, p_expected_stock INTEGER, p_target_stock INTEGER, p_stock_reason TEXT, p_brand TEXT, p_material TEXT,
    p_country_of_origin TEXT, p_manufacturer_info TEXT, p_weight_g NUMERIC, p_length_cm NUMERIC, p_width_cm NUMERIC, p_height_cm NUMERIC,
    p_is_fragile BOOLEAN, p_moq INTEGER, p_quantity_increment INTEGER, p_unit_of_sale TEXT, p_pieces_per_unit INTEGER, p_price_tiers JSONB
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_mrp NUMERIC;
    v_hsn_code TEXT;
    v_gst_rate NUMERIC;
    v_cost_price NUMERIC;
BEGIN
    SELECT mrp, hsn_code, gst_rate INTO v_mrp, v_hsn_code, v_gst_rate FROM public.product_variants WHERE id = p_variant_id;
    SELECT cost_price INTO v_cost_price FROM public.product_variant_costs WHERE variant_id = p_variant_id;
    RETURN public.update_simple_product_and_variant_v4(
        p_product_id, p_variant_id, p_name, p_category_id, p_description, p_price, p_compare_at_price, p_is_active, p_expected_stock, p_target_stock, p_stock_reason, p_brand, p_material, p_country_of_origin, p_manufacturer_info, p_weight_g, p_length_cm, p_width_cm, p_height_cm, p_is_fragile, p_moq, p_quantity_increment, p_unit_of_sale, p_pieces_per_unit, p_price_tiers,
        v_mrp, v_hsn_code, v_gst_rate, v_cost_price
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.save_variable_product_v3(
    p_product_id UUID, p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_is_active BOOLEAN, p_brand TEXT, p_material TEXT, p_country_of_origin TEXT, p_manufacturer_info TEXT, p_variants JSONB
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    RETURN public.save_variable_product_v4(
        p_product_id, p_name, p_slug, p_category_id, p_description, p_is_active, p_brand, p_material, p_country_of_origin, p_manufacturer_info, p_variants
    );
END;
$$;

-- v2 wrappers
CREATE OR REPLACE FUNCTION public.create_simple_product_with_variant_v2(
    p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC, p_stock_quantity INTEGER, p_is_active BOOLEAN, p_brand TEXT, p_material TEXT, p_country_of_origin TEXT, p_manufacturer_info TEXT, p_weight_g NUMERIC, p_length_cm NUMERIC, p_width_cm NUMERIC, p_height_cm NUMERIC, p_is_fragile BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    RETURN public.create_simple_product_with_variant_v4(
        p_name, p_slug, p_category_id, p_description, p_price, p_compare_at_price, p_stock_quantity, p_is_active, p_brand, p_material, p_country_of_origin, p_manufacturer_info, p_weight_g, p_length_cm, p_width_cm, p_height_cm, p_is_fragile,
        1, 1, 'piece', 1, '[]'::jsonb, NULL, NULL, NULL, NULL
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_simple_product_and_variant_v2(
    p_product_id UUID, p_variant_id UUID, p_name TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC, p_is_active BOOLEAN, p_expected_stock INTEGER, p_target_stock INTEGER, p_stock_reason TEXT, p_brand TEXT, p_material TEXT, p_country_of_origin TEXT, p_manufacturer_info TEXT, p_weight_g NUMERIC, p_length_cm NUMERIC, p_width_cm NUMERIC, p_height_cm NUMERIC, p_is_fragile BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_mrp NUMERIC;
    v_hsn_code TEXT;
    v_gst_rate NUMERIC;
    v_cost_price NUMERIC;
BEGIN
    SELECT mrp, hsn_code, gst_rate INTO v_mrp, v_hsn_code, v_gst_rate FROM public.product_variants WHERE id = p_variant_id;
    SELECT cost_price INTO v_cost_price FROM public.product_variant_costs WHERE variant_id = p_variant_id;
    RETURN public.update_simple_product_and_variant_v4(
        p_product_id, p_variant_id, p_name, p_category_id, p_description, p_price, p_compare_at_price, p_is_active, p_expected_stock, p_target_stock, p_stock_reason, p_brand, p_material, p_country_of_origin, p_manufacturer_info, p_weight_g, p_length_cm, p_width_cm, p_height_cm, p_is_fragile,
        NULL, NULL, NULL, NULL, NULL,
        v_mrp, v_hsn_code, v_gst_rate, v_cost_price
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.save_variable_product_v2(
    p_product_id UUID, p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_is_active BOOLEAN, p_brand TEXT, p_material TEXT, p_country_of_origin TEXT, p_manufacturer_info TEXT, p_variants JSONB
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    RETURN public.save_variable_product_v4(
        p_product_id, p_name, p_slug, p_category_id, p_description, p_is_active, p_brand, p_material, p_country_of_origin, p_manufacturer_info, p_variants
    );
END;
$$;

-- v1 wrappers
CREATE OR REPLACE FUNCTION public.create_simple_product_with_variant(
    p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC, p_stock_quantity INTEGER, p_is_active BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    RETURN public.create_simple_product_with_variant_v4(
        p_name, p_slug, p_category_id, p_description, p_price, p_compare_at_price, p_stock_quantity, p_is_active,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false, 1, 1, 'piece', 1, '[]'::jsonb, NULL, NULL, NULL, NULL
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_simple_product_and_variant(
    p_product_id UUID, p_variant_id UUID, p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC, p_is_active BOOLEAN, p_expected_stock INTEGER, p_target_stock INTEGER, p_stock_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_brand TEXT := NULL; v_material TEXT := NULL; v_country TEXT := NULL; v_mfg TEXT := NULL;
    v_weight_g NUMERIC := NULL; v_length_cm NUMERIC := NULL; v_width_cm NUMERIC := NULL; v_height_cm NUMERIC := NULL; v_is_fragile BOOLEAN := false;
    v_mrp NUMERIC; v_hsn_code TEXT; v_gst_rate NUMERIC; v_cost_price NUMERIC;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN RAISE EXCEPTION 'Unauthorized.'; END IF;
    SELECT brand, material, country_of_origin, manufacturer_info INTO v_brand, v_material, v_country, v_mfg FROM public.products WHERE id = p_product_id FOR UPDATE;
    SELECT weight_g, length_cm, width_cm, height_cm, is_fragile, mrp, hsn_code, gst_rate INTO v_weight_g, v_length_cm, v_width_cm, v_height_cm, v_is_fragile, v_mrp, v_hsn_code, v_gst_rate FROM public.product_variants WHERE id = p_variant_id AND product_id = p_product_id FOR UPDATE;
    SELECT cost_price INTO v_cost_price FROM public.product_variant_costs WHERE variant_id = p_variant_id;
    RETURN public.update_simple_product_and_variant_v4(
        p_product_id, p_variant_id, p_name, p_category_id, p_description, p_price, p_compare_at_price, p_is_active, p_expected_stock, p_target_stock, p_stock_reason,
        v_brand, v_material, v_country, v_mfg, v_weight_g, v_length_cm, v_width_cm, v_height_cm, v_is_fragile, NULL, NULL, NULL, NULL, NULL,
        v_mrp, v_hsn_code, v_gst_rate, v_cost_price
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.save_variable_product(
    p_product_id UUID, p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_is_active BOOLEAN, p_variants JSONB
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_brand TEXT := NULL; v_material TEXT := NULL; v_country TEXT := NULL; v_mfg TEXT := NULL;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN RAISE EXCEPTION 'Unauthorized.'; END IF;
    IF p_product_id IS NOT NULL THEN
        SELECT brand, material, country_of_origin, manufacturer_info INTO v_brand, v_material, v_country, v_mfg FROM public.products WHERE id = p_product_id FOR UPDATE;
    END IF;
    RETURN public.save_variable_product_v4(p_product_id, p_name, p_slug, p_category_id, p_description, p_is_active, v_brand, v_material, v_country, v_mfg, p_variants);
END;
$$;

ROLLBACK;

