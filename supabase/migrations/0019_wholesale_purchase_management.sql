BEGIN;

-- ============================================================
-- 1. ADD WHOLESALE FIELDS TO PRODUCT VARIANTS
-- ============================================================
ALTER TABLE public.product_variants
    ADD COLUMN moq INTEGER NOT NULL DEFAULT 1 CHECK (moq BETWEEN 1 AND 100000),
    ADD COLUMN quantity_increment INTEGER NOT NULL DEFAULT 1 CHECK (quantity_increment >= 1),
    ADD COLUMN unit_of_sale TEXT NOT NULL DEFAULT 'piece' CHECK (unit_of_sale IN ('piece', 'pack', 'dozen', 'box', 'set')),
    ADD COLUMN pieces_per_unit INTEGER NOT NULL DEFAULT 1 CHECK (pieces_per_unit >= 1),
    ADD CONSTRAINT product_variants_selling_unit_check CHECK (
        (unit_of_sale = 'piece' AND pieces_per_unit = 1) OR
        (unit_of_sale = 'dozen' AND pieces_per_unit = 12) OR
        (unit_of_sale IN ('pack', 'box', 'set') AND pieces_per_unit > 0)
    );

-- ============================================================
-- 2. ADD PRICE TIERS TABLE
-- ============================================================
CREATE TABLE public.product_variant_price_tiers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    variant_id UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE CASCADE,
    min_quantity INTEGER NOT NULL CHECK (min_quantity BETWEEN 1 AND 100000),
    unit_price NUMERIC NOT NULL CHECK (unit_price > 0 AND unit_price = pg_catalog.round(unit_price, 2) AND unit_price::text NOT IN ('NaN', 'Infinity', '-Infinity')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (variant_id, min_quantity)
);

CREATE OR REPLACE FUNCTION public.sync_product_variant_price_tiers_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_sync_product_variant_price_tiers_updated_at
BEFORE UPDATE ON public.product_variant_price_tiers
FOR EACH ROW EXECUTE FUNCTION public.sync_product_variant_price_tiers_updated_at();

-- TABLE SECURITY
ALTER TABLE public.product_variant_price_tiers ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access on active product_variant_price_tiers" ON public.product_variant_price_tiers
    FOR SELECT TO PUBLIC
    USING (
        EXISTS (
            SELECT 1 FROM public.product_variants v
            JOIN public.products p ON p.id = v.product_id
            WHERE v.id = product_variant_price_tiers.variant_id
              AND v.is_active = true
              AND p.is_active = true
        )
    );

CREATE POLICY "Allow admin read access on product_variant_price_tiers" ON public.product_variant_price_tiers
    FOR SELECT TO authenticated
    USING (public.is_admin(auth.uid()));

REVOKE ALL PRIVILEGES ON TABLE public.product_variant_price_tiers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.product_variant_price_tiers TO PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.product_variant_price_tiers TO service_role;

-- ============================================================
-- 3. ADD SELLING UNIT SNAPSHOTS TO ORDER ITEMS
-- ============================================================
ALTER TABLE public.order_items
    ADD COLUMN unit_of_sale_snapshot TEXT NOT NULL DEFAULT 'piece',
    ADD COLUMN pieces_per_unit_snapshot INTEGER NOT NULL DEFAULT 1,
    ADD CONSTRAINT order_items_selling_unit_check CHECK (
        (unit_of_sale_snapshot = 'piece' AND pieces_per_unit_snapshot = 1) OR
        (unit_of_sale_snapshot = 'dozen' AND pieces_per_unit_snapshot = 12) OR
        (unit_of_sale_snapshot IN ('pack', 'box', 'set') AND pieces_per_unit_snapshot > 0)
    );

-- ============================================================
-- 4. VALIDATION FUNCTIONS
-- ============================================================

CREATE OR REPLACE FUNCTION public.validate_product_variant_tiers(
    p_base_price NUMERIC,
    p_moq INTEGER,
    p_quantity_increment INTEGER,
    p_tiers JSONB
) RETURNS VOID
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_tier RECORD;
    v_last_qty INTEGER := 0;
    v_last_price NUMERIC := p_base_price;
BEGIN
    IF p_tiers IS NULL THEN
        RETURN;
    END IF;

    IF pg_catalog.jsonb_typeof(p_tiers) <> 'array' THEN
        RAISE EXCEPTION 'Price tiers must be an array.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(p_tiers) AS j(value)
        WHERE pg_catalog.jsonb_typeof(j.value) IS DISTINCT FROM 'object'
           OR pg_catalog.jsonb_typeof(j.value->'min_quantity') IS DISTINCT FROM 'number'
           OR pg_catalog.jsonb_typeof(j.value->'unit_price') IS DISTINCT FROM 'number'
    ) THEN
        RAISE EXCEPTION 'Each price tier requires numeric min_quantity and unit_price.';
    END IF;

    FOR v_tier IN SELECT * FROM pg_catalog.jsonb_to_recordset(p_tiers) AS t(min_quantity NUMERIC, unit_price NUMERIC) ORDER BY min_quantity ASC
    LOOP
        IF v_tier.min_quantity IS NULL OR v_tier.unit_price IS NULL THEN
            RAISE EXCEPTION 'Tier minimum quantity and unit price are required and must be numeric.';
        END IF;
        IF v_tier.min_quantity <= 0 OR v_tier.unit_price <= 0 THEN
            RAISE EXCEPTION 'Tier minimum quantity and unit price must be positive.';
        END IF;
        IF v_tier.min_quantity <> pg_catalog.trunc(v_tier.min_quantity) THEN
            RAISE EXCEPTION 'Tier minimum quantity must be an integer.';
        END IF;
        IF v_tier.min_quantity > 100000 THEN
            RAISE EXCEPTION 'Tier minimum quantity cannot exceed checkout limit of 100,000 units.';
        END IF;
        IF v_tier.unit_price <> pg_catalog.round(v_tier.unit_price, 2) THEN
            RAISE EXCEPTION 'Tier price must have a maximum of two decimal places.';
        END IF;
        IF v_tier.unit_price::text IN ('NaN', 'Infinity', '-Infinity') THEN
            RAISE EXCEPTION 'Tier price must be finite.';
        END IF;

        IF v_tier.unit_price >= v_last_price THEN
            IF v_last_price = p_base_price THEN
                RAISE EXCEPTION 'Tier price (%) must be strictly less than the base price (%).', v_tier.unit_price, p_base_price;
            ELSE
                RAISE EXCEPTION 'Successive tier prices must decrease as quantity increases (at % vs previous %).', v_tier.unit_price, v_last_price;
            END IF;
        END IF;

        IF v_tier.min_quantity <= v_last_qty THEN
            RAISE EXCEPTION 'Tier minimum quantities must be unique and strictly increasing.';
        END IF;

        IF v_tier.min_quantity < p_moq THEN
            RAISE EXCEPTION 'Tier minimum quantity (%) cannot be less than MOQ (%).', v_tier.min_quantity, p_moq;
        END IF;

        IF (v_tier.min_quantity - p_moq) % p_quantity_increment <> 0 THEN
            RAISE EXCEPTION 'Tier minimum quantity (%) must be MOQ (%) plus a multiple of the quantity increment (%).', v_tier.min_quantity, p_moq, p_quantity_increment;
        END IF;

        v_last_qty := v_tier.min_quantity::INTEGER;
        v_last_price := v_tier.unit_price;
    END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_product_variant_tiers(NUMERIC, INTEGER, INTEGER, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_product_variant_tiers(NUMERIC, INTEGER, INTEGER, JSONB) TO service_role;

CREATE OR REPLACE FUNCTION public.check_selling_unit_change_allowed(
    p_variant_id UUID,
    p_new_unit_of_sale TEXT,
    p_new_pieces_per_unit INTEGER,
    p_new_weight_g NUMERIC,
    p_new_length_cm NUMERIC,
    p_new_width_cm NUMERIC,
    p_new_height_cm NUMERIC
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_old_unit TEXT;
    v_old_pieces INTEGER;
    v_old_stock INTEGER;
    v_old_weight NUMERIC;
    v_old_length NUMERIC;
    v_old_width NUMERIC;
    v_old_height NUMERIC;
BEGIN
    SELECT unit_of_sale, pieces_per_unit, stock_quantity, weight_g, length_cm, width_cm, height_cm
    INTO v_old_unit, v_old_pieces, v_old_stock, v_old_weight, v_old_length, v_old_width, v_old_height
    FROM public.product_variants WHERE id = p_variant_id;

    IF NOT FOUND THEN RETURN; END IF;

    IF v_old_unit IS NOT DISTINCT FROM p_new_unit_of_sale AND v_old_pieces IS NOT DISTINCT FROM p_new_pieces_per_unit THEN
        RETURN;
    END IF;

    IF v_old_stock > 0 THEN
        RAISE EXCEPTION 'Cannot change selling unit configuration when stock quantity is greater than zero. Create a new variant/SKU instead.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.inventory_movements
        WHERE variant_id = p_variant_id
        AND (movement_type <> 'opening_stock' OR quantity <> 0 OR quantity_before <> 0 OR quantity_after <> 0)
    ) THEN
        RAISE EXCEPTION 'Cannot change selling unit configuration because this variant has nonzero inventory movement history. Create a new variant/SKU instead.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.inventory_reservations WHERE variant_id = p_variant_id) THEN
        RAISE EXCEPTION 'Cannot change selling unit configuration because this variant has inventory reservations. Create a new variant/SKU instead.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.order_items WHERE variant_id = p_variant_id) THEN
        RAISE EXCEPTION 'Cannot change selling unit configuration because this variant is part of historical orders. Create a new variant/SKU instead.';
    END IF;

    IF (p_new_weight_g IS NOT NULL OR p_new_length_cm IS NOT NULL) AND
       v_old_weight IS NOT DISTINCT FROM p_new_weight_g AND
       v_old_length IS NOT DISTINCT FROM p_new_length_cm AND
       v_old_width IS NOT DISTINCT FROM p_new_width_cm AND
       v_old_height IS NOT DISTINCT FROM p_new_height_cm THEN
        RAISE EXCEPTION 'Shipping measurements must be explicitly cleared or reconfirmed (updated) when changing the selling unit configuration.';
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.check_selling_unit_change_allowed(UUID, TEXT, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_selling_unit_change_allowed(UUID, TEXT, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC) TO service_role;

-- ============================================================
-- 5. NEW RPC: create_simple_product_with_variant_v3
-- ============================================================

CREATE OR REPLACE FUNCTION public.create_simple_product_with_variant_v3(
    p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC,
    p_stock_quantity INTEGER, p_is_active BOOLEAN, p_brand TEXT, p_material TEXT, p_country_of_origin TEXT,
    p_manufacturer_info TEXT, p_weight_g NUMERIC, p_length_cm NUMERIC, p_width_cm NUMERIC, p_height_cm NUMERIC,
    p_is_fragile BOOLEAN, p_moq INTEGER, p_quantity_increment INTEGER, p_unit_of_sale TEXT, p_pieces_per_unit INTEGER,
    p_price_tiers JSONB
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
        product_id, sku, price, compare_at_price, stock_quantity, is_default, is_active, weight_g, length_cm, width_cm, height_cm, is_fragile, moq, quantity_increment, unit_of_sale, pieces_per_unit
    ) VALUES (
        v_product_id, v_sku, p_price, p_compare_at_price, p_stock_quantity, true, p_is_active, p_weight_g, p_length_cm, p_width_cm, p_height_cm, COALESCE(p_is_fragile, false), COALESCE(p_moq, 1), COALESCE(p_quantity_increment, 1), COALESCE(p_unit_of_sale, 'piece'), COALESCE(p_pieces_per_unit, 1)
    ) RETURNING id INTO v_variant_id;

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

REVOKE ALL ON FUNCTION public.create_simple_product_with_variant_v3(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, INTEGER, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_simple_product_with_variant_v3(TEXT, TEXT, UUID, TEXT, NUMERIC, NUMERIC, INTEGER, BOOLEAN, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, INTEGER, JSONB) TO authenticated;

-- ============================================================
-- 6. NEW RPC: update_simple_product_and_variant_v3
-- ============================================================

CREATE OR REPLACE FUNCTION public.update_simple_product_and_variant_v3(
    p_product_id UUID, p_variant_id UUID, p_name TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC,
    p_is_active BOOLEAN, p_expected_stock INTEGER, p_target_stock INTEGER, p_stock_reason TEXT, p_brand TEXT, p_material TEXT,
    p_country_of_origin TEXT, p_manufacturer_info TEXT, p_weight_g NUMERIC, p_length_cm NUMERIC, p_width_cm NUMERIC, p_height_cm NUMERIC,
    p_is_fragile BOOLEAN, p_moq INTEGER, p_quantity_increment INTEGER, p_unit_of_sale TEXT, p_pieces_per_unit INTEGER, p_price_tiers JSONB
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
    UPDATE public.product_variants SET price = p_price, compare_at_price = p_compare_at_price, is_active = p_is_active, weight_g = p_weight_g, length_cm = p_length_cm, width_cm = p_width_cm, height_cm = p_height_cm, is_fragile = COALESCE(p_is_fragile, false), moq = v_moq, quantity_increment = v_quantity_increment, unit_of_sale = v_unit_of_sale, pieces_per_unit = v_pieces_per_unit, updated_at = NOW() WHERE id = p_variant_id;

    RETURN pg_catalog.jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.update_simple_product_and_variant_v3(UUID, UUID, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, INTEGER, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_simple_product_and_variant_v3(UUID, UUID, TEXT, UUID, TEXT, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, INTEGER, INTEGER, TEXT, INTEGER, JSONB) TO authenticated;

-- ============================================================
-- 7. NEW RPC: save_variable_product_v3
-- ============================================================

CREATE OR REPLACE FUNCTION public.save_variable_product_v3(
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
            SELECT * INTO v_existing_variant FROM public.product_variants WHERE id = v_var_id AND product_id = v_prod_id;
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

            INSERT INTO public.product_variants (product_id, sku, attributes, price, compare_at_price, stock_quantity, is_default, is_active, weight_g, length_cm, width_cm, height_cm, is_fragile, moq, quantity_increment, unit_of_sale, pieces_per_unit) VALUES (v_prod_id, public.generate_next_sku(), v_variant->'attributes', v_price, v_compare, v_target, v_is_default, v_is_active_var, v_weight_g, v_length_cm, v_width_cm, v_height_cm, v_is_fragile, v_moq, v_quantity_increment, v_unit_of_sale, v_pieces_per_unit) RETURNING id INTO v_var_id;
            INSERT INTO public.inventory_movements (variant_id, movement_type, quantity, quantity_before, quantity_after, notes, created_by) VALUES (v_var_id, 'opening_stock', v_target, 0, v_target, 'Initial stock for new variant', v_user_id);

            v_price_tiers := v_variant->'price_tiers';
            IF v_price_tiers IS NOT NULL AND pg_catalog.jsonb_array_length(v_price_tiers) > 0 THEN
                FOR v_tier IN SELECT * FROM pg_catalog.jsonb_to_recordset(v_price_tiers) AS t(min_quantity NUMERIC, unit_price NUMERIC) LOOP
                    INSERT INTO public.product_variant_price_tiers (variant_id, min_quantity, unit_price) VALUES (v_var_id, v_tier.min_quantity::INTEGER, v_tier.unit_price);
                END LOOP;
            END IF;
        ELSE
            SELECT * INTO v_existing_variant FROM public.product_variants WHERE id = v_var_id AND product_id = v_prod_id;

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

            UPDATE public.product_variants SET attributes = v_variant->'attributes', is_default = v_is_default, is_active = v_is_active_var, price = v_price, compare_at_price = v_compare, stock_quantity = v_target, weight_g = v_weight_g, length_cm = v_length_cm, width_cm = v_width_cm, height_cm = v_height_cm, is_fragile = v_is_fragile, moq = v_moq, quantity_increment = v_quantity_increment, unit_of_sale = v_unit_of_sale, pieces_per_unit = v_pieces_per_unit, updated_at = NOW() WHERE id = v_var_id AND product_id = v_prod_id;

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

REVOKE ALL ON FUNCTION public.save_variable_product_v3(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_variable_product_v3(UUID, TEXT, TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, JSONB) TO authenticated;

-- ============================================================
-- 8. REDEFINE V1 & V2 WRAPPERS (PROPER LOCKING & PRESERVATION)
-- ============================================================

CREATE OR REPLACE FUNCTION public.create_simple_product_with_variant_v2(
    p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC, p_stock_quantity INTEGER, p_is_active BOOLEAN, p_brand TEXT, p_material TEXT, p_country_of_origin TEXT, p_manufacturer_info TEXT, p_weight_g NUMERIC, p_length_cm NUMERIC, p_width_cm NUMERIC, p_height_cm NUMERIC, p_is_fragile BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    RETURN public.create_simple_product_with_variant_v3(
        p_name, p_slug, p_category_id, p_description, p_price, p_compare_at_price, p_stock_quantity, p_is_active, p_brand, p_material, p_country_of_origin, p_manufacturer_info, p_weight_g, p_length_cm, p_width_cm, p_height_cm, p_is_fragile,
        1, 1, 'piece', 1, '[]'::jsonb
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_simple_product_and_variant_v2(
    p_product_id UUID, p_variant_id UUID, p_name TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC, p_is_active BOOLEAN, p_expected_stock INTEGER, p_target_stock INTEGER, p_stock_reason TEXT, p_brand TEXT, p_material TEXT, p_country_of_origin TEXT, p_manufacturer_info TEXT, p_weight_g NUMERIC, p_length_cm NUMERIC, p_width_cm NUMERIC, p_height_cm NUMERIC, p_is_fragile BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    -- V3 natively preserves existing wholesale parameters if passed as NULL.
    RETURN public.update_simple_product_and_variant_v3(
        p_product_id, p_variant_id, p_name, p_category_id, p_description, p_price, p_compare_at_price, p_is_active, p_expected_stock, p_target_stock, p_stock_reason, p_brand, p_material, p_country_of_origin, p_manufacturer_info, p_weight_g, p_length_cm, p_width_cm, p_height_cm, p_is_fragile,
        NULL, NULL, NULL, NULL, NULL
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.save_variable_product_v2(
    p_product_id UUID, p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_is_active BOOLEAN, p_brand TEXT, p_material TEXT, p_country_of_origin TEXT, p_manufacturer_info TEXT, p_variants JSONB
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    -- V3 does not mutate missing wholesale keys in the p_variants JSON objects.
    RETURN public.save_variable_product_v3(
        p_product_id, p_name, p_slug, p_category_id, p_description, p_is_active, p_brand, p_material, p_country_of_origin, p_manufacturer_info, p_variants
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_simple_product_with_variant(
    p_name TEXT, p_slug TEXT, p_category_id UUID, p_description TEXT, p_price NUMERIC, p_compare_at_price NUMERIC, p_stock_quantity INTEGER, p_is_active BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    RETURN public.create_simple_product_with_variant_v3(
        p_name, p_slug, p_category_id, p_description, p_price, p_compare_at_price, p_stock_quantity, p_is_active,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false, 1, 1, 'piece', 1, '[]'::jsonb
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
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN RAISE EXCEPTION 'Unauthorized.'; END IF;
    SELECT brand, material, country_of_origin, manufacturer_info INTO v_brand, v_material, v_country, v_mfg FROM public.products WHERE id = p_product_id FOR UPDATE;
    SELECT weight_g, length_cm, width_cm, height_cm, is_fragile INTO v_weight_g, v_length_cm, v_width_cm, v_height_cm, v_is_fragile FROM public.product_variants WHERE id = p_variant_id AND product_id = p_product_id FOR UPDATE;
    RETURN public.update_simple_product_and_variant_v3(
        p_product_id, p_variant_id, p_name, p_category_id, p_description, p_price, p_compare_at_price, p_is_active, p_expected_stock, p_target_stock, p_stock_reason,
        v_brand, v_material, v_country, v_mfg, v_weight_g, v_length_cm, v_width_cm, v_height_cm, v_is_fragile, NULL, NULL, NULL, NULL, NULL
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
    RETURN public.save_variable_product_v3(p_product_id, p_name, p_slug, p_category_id, p_description, p_is_active, v_brand, v_material, v_country, v_mfg, p_variants);
END;
$$;

-- ============================================================
-- 9. UPDATE CHECKOUT TO ENFORCE MOQ AND TIERS (SINGLE PRICE EVALUATION)
-- ============================================================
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
    v_tier_price NUMERIC;
    v_effective_price NUMERIC;
    v_lines_data JSONB := '[]'::jsonb;
BEGIN
    IF p_customer_id IS NULL OR p_idempotency_key IS NULL THEN RAISE EXCEPTION 'Customer identity and idempotency key are required.'; END IF;
    IF p_shipping_address_id IS NULL OR p_billing_address_id IS NULL THEN RAISE EXCEPTION 'Shipping and billing addresses are required.'; END IF;
    IF pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Cart must be a JSON array.'; END IF;
    IF pg_catalog.jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 OR pg_catalog.octet_length(p_items::TEXT) > 65536 THEN RAISE EXCEPTION 'Cart must contain 1 to 100 items and be at most 64 KiB.'; END IF;

    FOR v_item IN SELECT j.value FROM pg_catalog.jsonb_array_elements(p_items) AS j(value) LOOP
        IF pg_catalog.jsonb_typeof(v_item) IS DISTINCT FROM 'object' OR pg_catalog.jsonb_typeof(v_item->'product_id') IS DISTINCT FROM 'string' OR pg_catalog.jsonb_typeof(v_item->'variant_id') IS DISTINCT FROM 'string' OR pg_catalog.jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Each item requires product_id, variant_id and numeric quantity.'; END IF;
        v_product_id := (v_item->>'product_id')::UUID;
        v_variant_id := (v_item->>'variant_id')::UUID;
        v_quantity := (v_item->>'quantity')::NUMERIC;
        IF v_quantity < 1 OR v_quantity > v_max_quantity OR v_quantity <> pg_catalog.trunc(v_quantity) THEN RAISE EXCEPTION 'Each quantity must be a positive integer no greater than %.', v_max_quantity; END IF;
    END LOOP;

    IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_items) AS j(value) GROUP BY (j.value->>'variant_id')::UUID HAVING COUNT(DISTINCT (j.value->>'product_id')::UUID) > 1) THEN RAISE EXCEPTION 'Conflicting product IDs for the same variant.'; END IF;

    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('product_id', q.product_id, 'variant_id', q.variant_id, 'quantity', q.quantity) ORDER BY q.product_id, q.variant_id)
    INTO v_items FROM (SELECT (j.value->>'product_id')::UUID AS product_id, (j.value->>'variant_id')::UUID AS variant_id, SUM((j.value->>'quantity')::NUMERIC) AS quantity FROM pg_catalog.jsonb_array_elements(p_items) AS j(value) GROUP BY 1, 2) q;
    IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_items) AS j(value) WHERE (j.value->>'quantity')::NUMERIC > v_max_quantity) THEN RAISE EXCEPTION 'Aggregated quantity exceeds the per-variant limit.'; END IF;

    v_request := pg_catalog.jsonb_build_object('shipping_address_id', p_shipping_address_id, 'billing_address_id', p_billing_address_id, 'items', v_items);
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('alex_checkout:' || p_customer_id::TEXT || ':' || p_idempotency_key::TEXT, 0));

    SELECT o.* INTO v_order FROM public.orders o WHERE o.profile_id = p_customer_id AND o.idempotency_key = p_idempotency_key FOR UPDATE;
    IF FOUND THEN
        IF v_order.checkout_fingerprint IS DISTINCT FROM v_request THEN RAISE EXCEPTION 'Idempotency key reused with conflicting checkout details.'; END IF;
        RETURN pg_catalog.jsonb_build_object('success', true, 'replayed', true, 'order_id', v_order.id, 'status', CASE WHEN v_order.status = 'pending' AND v_order.checkout_expires_at <= pg_catalog.clock_timestamp() THEN 'expired' ELSE v_order.status END, 'subtotal_amount', v_order.subtotal_amount, 'shipping_charge', v_order.shipping_charge, 'total_amount', v_order.total_amount, 'expires_at', v_order.checkout_expires_at);
    END IF;

    PERFORM 1 FROM public.profiles p WHERE p.id = p_customer_id FOR KEY SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Customer profile not found.'; END IF;

    FOR v_address_id IN SELECT DISTINCT x.id FROM (VALUES (p_shipping_address_id), (p_billing_address_id)) x(id) ORDER BY x.id LOOP
        SELECT a.* INTO v_address FROM public.addresses a WHERE a.id = v_address_id AND a.profile_id = p_customer_id FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Address not found or unauthorized.'; END IF;
        IF COALESCE(pg_catalog.btrim(v_address.first_name), '') = '' OR COALESCE(pg_catalog.btrim(v_address.line1), '') = '' OR COALESCE(pg_catalog.btrim(v_address.city), '') = '' OR COALESCE(pg_catalog.btrim(v_address.postal_code), '') = '' OR COALESCE(pg_catalog.btrim(v_address.country), '') = '' THEN RAISE EXCEPTION 'Address requires recipient first name, line1, city, postal code and country.'; END IF;
        IF v_address_id = p_shipping_address_id THEN v_shipping := pg_catalog.to_jsonb(v_address) - 'profile_id' - 'created_at' - 'updated_at'; END IF;
        IF v_address_id = p_billing_address_id THEN v_billing := pg_catalog.to_jsonb(v_address) - 'profile_id' - 'created_at' - 'updated_at'; END IF;
    END LOOP;

    FOR v_product_id IN SELECT DISTINCT (j.value->>'product_id')::UUID FROM pg_catalog.jsonb_array_elements(v_items) AS j(value) ORDER BY 1 LOOP
        SELECT p.* INTO v_product FROM public.products p WHERE p.id = v_product_id FOR UPDATE;
        IF NOT FOUND OR v_product.is_active IS NOT TRUE THEN RAISE EXCEPTION 'Product % is unavailable.', v_product_id; END IF;
    END LOOP;
    FOR v_line IN SELECT (j.value->>'variant_id')::UUID AS variant_id, (j.value->>'product_id')::UUID AS product_id FROM pg_catalog.jsonb_array_elements(v_items) AS j(value) ORDER BY 1 LOOP
        SELECT v.* INTO v_variant FROM public.product_variants v WHERE v.id = v_line.variant_id AND v.product_id = v_line.product_id FOR UPDATE;
        IF NOT FOUND OR v_variant.is_active IS NOT TRUE THEN RAISE EXCEPTION 'Variant % is unavailable or does not belong to the product.', v_line.variant_id; END IF;
    END LOOP;

    v_now := pg_catalog.clock_timestamp();
    FOR v_line IN SELECT (j.value->>'variant_id')::UUID AS variant_id, (j.value->>'product_id')::UUID AS product_id, ((j.value->>'quantity')::NUMERIC)::INTEGER AS quantity FROM pg_catalog.jsonb_array_elements(v_items) AS j(value) LOOP
        SELECT v.* INTO STRICT v_variant FROM public.product_variants v WHERE v.id = v_line.variant_id AND v.product_id = v_line.product_id;
        IF v_line.quantity < v_variant.moq THEN RAISE EXCEPTION 'Quantity for SKU % is below minimum order quantity %.', v_variant.sku, v_variant.moq; END IF;
        IF (v_line.quantity - v_variant.moq) % v_variant.quantity_increment <> 0 THEN RAISE EXCEPTION 'Quantity for SKU % must be a valid multiple of the increment starting from the MOQ.', v_variant.sku; END IF;

        SELECT COALESCE(SUM(r.quantity), 0) INTO v_reserved FROM public.inventory_reservations r WHERE r.variant_id = v_line.variant_id AND r.status = 'active' AND r.expires_at > v_now;
        IF v_line.quantity > v_variant.stock_quantity::BIGINT - v_reserved THEN RAISE EXCEPTION 'Insufficient available stock for SKU %.', v_variant.sku; END IF;

        SELECT unit_price INTO v_tier_price FROM public.product_variant_price_tiers WHERE variant_id = v_variant.id AND min_quantity <= v_line.quantity ORDER BY min_quantity DESC LIMIT 1;
        v_effective_price := COALESCE(v_tier_price, v_variant.price);

        IF v_effective_price IS NULL OR v_effective_price::TEXT IN ('NaN', 'Infinity', '-Infinity') OR v_effective_price < 0 OR v_effective_price <> pg_catalog.round(v_effective_price, 2) THEN RAISE EXCEPTION 'Invalid INR price for SKU %.', v_variant.sku; END IF;
        v_line_total := v_effective_price * v_line.quantity;
        v_subtotal := v_subtotal + v_line_total;
        IF v_subtotal + v_shipping_charge > v_max_amount THEN RAISE EXCEPTION 'Order total exceeds supported monetary range.'; END IF;

        v_lines_data := v_lines_data || pg_catalog.jsonb_build_object('product_id', v_line.product_id, 'variant_id', v_line.variant_id, 'quantity', v_line.quantity, 'effective_price', v_effective_price, 'line_total', v_line_total);
    END LOOP;
    v_total := v_subtotal + v_shipping_charge;
    v_expiry := pg_catalog.clock_timestamp() + INTERVAL '15 minutes';

    INSERT INTO public.orders (profile_id, shipping_address_id, billing_address_id, shipping_address_snapshot, billing_address_snapshot, status, subtotal_amount, shipping_charge, total_amount, idempotency_key, checkout_fingerprint, checkout_expires_at) VALUES (p_customer_id, p_shipping_address_id, p_billing_address_id, v_shipping, v_billing, 'pending', v_subtotal, v_shipping_charge, v_total, p_idempotency_key, v_request, v_expiry) RETURNING * INTO v_order;

    FOR v_line IN SELECT (j.value->>'variant_id')::UUID AS variant_id, (j.value->>'product_id')::UUID AS product_id, ((j.value->>'quantity')::NUMERIC)::INTEGER AS quantity, (j.value->>'effective_price')::NUMERIC AS effective_price, (j.value->>'line_total')::NUMERIC AS line_total FROM pg_catalog.jsonb_array_elements(v_lines_data) AS j(value) LOOP
        SELECT p.* INTO STRICT v_product FROM public.products p WHERE p.id = v_line.product_id;
        SELECT v.* INTO STRICT v_variant FROM public.product_variants v WHERE v.id = v_line.variant_id AND v.product_id = v_line.product_id;

        INSERT INTO public.order_items (order_id, product_id, variant_id, product_name_snapshot, product_sku_snapshot, variant_sku_snapshot, variant_attributes_snapshot, quantity, purchase_price, line_total, unit_of_sale_snapshot, pieces_per_unit_snapshot) VALUES (v_order.id, v_product.id, v_variant.id, v_product.name, v_product.sku, v_variant.sku, v_variant.attributes, v_line.quantity, v_line.effective_price, v_line.line_total, v_variant.unit_of_sale, v_variant.pieces_per_unit);
        INSERT INTO public.inventory_reservations (order_id, variant_id, quantity, status, expires_at) VALUES (v_order.id, v_variant.id, v_line.quantity, 'active', v_expiry);
    END LOOP;

    RETURN pg_catalog.jsonb_build_object('success', true, 'replayed', false, 'order_id', v_order.id, 'status', v_order.status, 'subtotal_amount', v_subtotal, 'shipping_charge', v_shipping_charge, 'total_amount', v_total, 'expires_at', v_expiry);
END;
$$;

REVOKE ALL ON FUNCTION public.initiate_checkout(UUID, UUID, UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.initiate_checkout(UUID, UUID, UUID, UUID, JSONB) TO service_role;

COMMIT;
