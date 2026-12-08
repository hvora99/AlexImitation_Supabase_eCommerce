BEGIN;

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
