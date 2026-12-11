-- ============================================================
-- PHASE 13C.6 PREDEPLOYMENT INTEGRATION TEST FOR MIGRATION 0023
-- Run in Supabase SQL Editor. Ends cleanly in ROLLBACK.
-- Does NOT insert fabricated rows into storage.objects.
-- ============================================================

BEGIN;

-- ============================================================
-- 1. APPLY MIGRATION 0023 DDL INSIDE TRANSACTION
-- ============================================================

DO $$
BEGIN
    IF to_regprocedure('public.is_admin(uuid)') IS NULL THEN
        RAISE EXCEPTION 'Pre-flight check failed: Required function public.is_admin(uuid) is missing.';
    END IF;

    IF to_regclass('public.products') IS NULL OR to_regclass('public.product_images') IS NULL THEN
        RAISE EXCEPTION 'Pre-flight check failed: Required tables public.products or public.product_images are missing.';
    END IF;

    IF to_regclass('storage.objects') IS NULL THEN
        RAISE EXCEPTION 'Pre-flight check failed: Required table storage.objects is missing.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'storage'
          AND table_name = 'objects'
          AND column_name = 'bucket_id'
    ) OR NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'storage'
          AND table_name = 'objects'
          AND column_name = 'name'
    ) OR NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'storage'
          AND table_name = 'objects'
          AND column_name = 'owner_id'
    ) THEN
        RAISE EXCEPTION 'Pre-flight check failed: Expected columns (bucket_id, name, owner_id) missing on storage.objects.';
    END IF;
END
$$;

DROP POLICY IF EXISTS "Admins can manage product images" ON public.product_images;
DROP POLICY IF EXISTS "Admins can view product images" ON public.product_images;

CREATE POLICY "Admins can view product images"
ON public.product_images
FOR SELECT
TO authenticated, service_role
USING (public.is_admin(auth.uid()));

REVOKE ALL PRIVILEGES ON TABLE public.product_images FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
    v_col TEXT;
BEGIN
    FOR v_col IN
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'product_images'
    LOOP
        EXECUTE format(
            'REVOKE ALL (%I) ON TABLE public.product_images FROM PUBLIC, anon, authenticated',
            v_col
        );
    END LOOP;
END
$$;

GRANT SELECT ON TABLE public.product_images TO anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.product_images TO service_role;

DO $$
BEGIN
    IF has_table_privilege('authenticated', 'public.product_images', 'INSERT')
       OR has_table_privilege('authenticated', 'public.product_images', 'UPDATE')
       OR has_table_privilege('authenticated', 'public.product_images', 'DELETE')
       OR has_table_privilege('authenticated', 'public.product_images', 'TRUNCATE')
       OR has_table_privilege('anon', 'public.product_images', 'INSERT')
       OR has_table_privilege('anon', 'public.product_images', 'UPDATE')
       OR has_table_privilege('anon', 'public.product_images', 'DELETE')
       OR has_table_privilege('anon', 'public.product_images', 'TRUNCATE')
       OR has_any_column_privilege('authenticated', 'public.product_images', 'INSERT, UPDATE')
       OR has_any_column_privilege('anon', 'public.product_images', 'INSERT, UPDATE') THEN
        RAISE EXCEPTION 'Privilege hardening failed: Direct write or TRUNCATE privileges remain on public.product_images.';
    END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.replace_product_images(
    p_product_id UUID,
    p_alt_text TEXT,
    p_desired_images JSONB,
    p_expected_images JSONB,
    p_deleted_ids UUID[] DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_product RECORD;
    v_current_snapshot JSONB;
    v_expected_snapshot JSONB;
    v_elem RECORD;
    v_is_new BOOLEAN;
    v_img_id UUID;
    v_url TEXT;
    v_target_order INTEGER;
    v_segments TEXT[];
    v_seg TEXT;
    v_storage_obj RECORD;
    v_retained_ids UUID[] := ARRAY[]::UUID[];
    v_seen_urls TEXT[] := ARRAY[]::TEXT[];
    v_deselected_ids UUID[] := ARRAY[]::UUID[];
    v_candidate_orphan_urls TEXT[] := ARRAY[]::TEXT[];
    v_orphan_paths TEXT[] := ARRAY[]::TEXT[];
    v_new_rows JSONB := '[]'::jsonb;
    v_order_updates JSONB := '[]'::jsonb;
    v_existing_url TEXT;
    v_effective_alt TEXT;
    v_result_images JSONB;
BEGIN
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can manage product images.';
    END IF;

    IF p_product_id IS NULL THEN
        RAISE EXCEPTION 'Product ID is required.';
    END IF;

    IF p_desired_images IS NULL OR pg_catalog.jsonb_typeof(p_desired_images) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Desired image list must be a JSON array.';
    END IF;

    IF pg_catalog.jsonb_array_length(p_desired_images) > 10 THEN
        RAISE EXCEPTION 'A product can have at most 10 images.';
    END IF;

    IF p_expected_images IS NULL OR pg_catalog.jsonb_typeof(p_expected_images) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Expected image snapshot must be a JSON array.';
    END IF;

    SELECT id, name
    INTO v_product
    FROM public.products
    WHERE id = p_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', p_product_id;
    END IF;

    PERFORM 1
    FROM public.product_images pi
    WHERE pi.product_id = p_product_id
    ORDER BY pi.id
    FOR UPDATE;

    SELECT COALESCE(
        pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object('id', pi.id, 'display_order', pi.display_order)
            ORDER BY pi.display_order ASC, pi.id ASC
        ),
        '[]'::jsonb
    )
    INTO v_current_snapshot
    FROM public.product_images pi
    WHERE pi.product_id = p_product_id;

    IF pg_catalog.jsonb_array_length(p_expected_images) = 0 THEN
        v_expected_snapshot := '[]'::jsonb;
    ELSE
        IF EXISTS (
            SELECT 1
            FROM pg_catalog.jsonb_array_elements(p_expected_images) AS e(val)
            WHERE pg_catalog.jsonb_typeof(e.val) IS DISTINCT FROM 'object'
               OR NULLIF(pg_catalog.btrim(e.val->>'id'), '') IS NULL
               OR (e.val->>'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               OR pg_catalog.jsonb_typeof(e.val->'display_order') IS DISTINCT FROM 'number'
        ) THEN
            RAISE EXCEPTION 'Invalid expected image snapshot format.';
        END IF;

        IF (
            SELECT pg_catalog.count(*) <> pg_catalog.count(DISTINCT (e.val->>'id')::UUID)
            FROM pg_catalog.jsonb_array_elements(p_expected_images) AS e(val)
        ) THEN
            RAISE EXCEPTION 'Duplicate image IDs in expected image snapshot.';
        END IF;

        SELECT COALESCE(
            pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                    'id', (e.val->>'id')::UUID,
                    'display_order', (e.val->>'display_order')::INTEGER
                )
                ORDER BY (e.val->>'display_order')::INTEGER ASC, (e.val->>'id')::UUID ASC
            ),
            '[]'::jsonb
        )
        INTO v_expected_snapshot
        FROM pg_catalog.jsonb_array_elements(p_expected_images) AS e(val);
    END IF;

    IF v_current_snapshot IS DISTINCT FROM v_expected_snapshot THEN
        RAISE EXCEPTION 'Stale image edit: Product images were modified concurrently by another session. Refresh and try again.';
    END IF;

    FOR v_elem IN
        SELECT value, ordinality
        FROM pg_catalog.jsonb_array_elements(p_desired_images) WITH ORDINALITY
    LOOP
        IF pg_catalog.jsonb_typeof(v_elem.value) IS DISTINCT FROM 'object' THEN
            RAISE EXCEPTION 'Each desired image entry must be an object.';
        END IF;

        IF pg_catalog.jsonb_typeof(v_elem.value->'is_new') IS DISTINCT FROM 'boolean' THEN
            RAISE EXCEPTION 'Each image entry must specify boolean is_new.';
        END IF;

        v_is_new := (v_elem.value->>'is_new')::BOOLEAN;
        v_target_order := (v_elem.ordinality - 1)::INTEGER;

        IF NOT v_is_new THEN
            IF NULLIF(pg_catalog.btrim(v_elem.value->>'id'), '') IS NULL
               OR (v_elem.value->>'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
                RAISE EXCEPTION 'Existing image entry at position % is missing a valid id.', v_target_order;
            END IF;

            v_img_id := (v_elem.value->>'id')::UUID;

            IF v_img_id = ANY(v_retained_ids) THEN
                RAISE EXCEPTION 'Duplicate existing image ID in desired list: %', v_img_id;
            END IF;

            SELECT pi.url
            INTO v_existing_url
            FROM public.product_images pi
            WHERE pi.id = v_img_id
              AND pi.product_id = p_product_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Image % does not belong to product %.', v_img_id, p_product_id;
            END IF;

            IF v_existing_url = ANY(v_seen_urls) THEN
                RAISE EXCEPTION 'Duplicate image reference in desired list: %', v_existing_url;
            END IF;

            v_retained_ids := pg_catalog.array_append(v_retained_ids, v_img_id);
            v_seen_urls := pg_catalog.array_append(v_seen_urls, v_existing_url);
            v_order_updates := v_order_updates || pg_catalog.jsonb_build_object(
                'id', v_img_id,
                'display_order', v_target_order
            );
        ELSE
            v_url := v_elem.value->>'url';
            IF v_url IS NULL OR v_url = '' OR pg_catalog.btrim(v_url) <> v_url THEN
                RAISE EXCEPTION 'Invalid image path at position %.', v_target_order;
            END IF;

            IF v_url ~ E'[\\x00-\\x1f\\x7f\\\\?#]'
               OR v_url ~ '^[a-zA-Z][a-zA-Z0-9+.-]*:'
               OR pg_catalog.left(v_url, 2) = '//'
               OR pg_catalog.left(v_url, 1) = '/'
               OR pg_catalog.right(v_url, 1) = '/' THEN
                RAISE EXCEPTION 'Invalid product-images bucket path: %', v_url;
            END IF;

            v_segments := pg_catalog.string_to_array(v_url, '/');
            IF pg_catalog.array_length(v_segments, 1) IS DISTINCT FROM 2 THEN
                RAISE EXCEPTION 'New image path must use canonical <product_id>/<uuid>.<ext> format: %', v_url;
            END IF;

            FOREACH v_seg IN ARRAY v_segments LOOP
                IF v_seg = '' OR v_seg = '.' OR v_seg = '..' THEN
                    RAISE EXCEPTION 'Invalid path segment in product image path: %', v_url;
                END IF;
            END LOOP;

            IF v_segments[1] IS DISTINCT FROM p_product_id::TEXT THEN
                RAISE EXCEPTION 'Foreign or non-product image path rejected: %', v_url;
            END IF;

            IF v_segments[2] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$' THEN
                RAISE EXCEPTION 'New image filename must use exact canonical UUID.<jpg|png|webp> format: %', v_url;
            END IF;

            IF v_url = ANY(v_seen_urls) THEN
                RAISE EXCEPTION 'Duplicate image reference in desired list: %', v_url;
            END IF;

            SELECT o.id, o.bucket_id, o.owner_id
            INTO v_storage_obj
            FROM storage.objects o
            WHERE o.bucket_id = 'product-images'
              AND o.name = v_url;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Image object does not exist in product-images storage: %', v_url;
            END IF;

            IF v_storage_obj.owner_id IS DISTINCT FROM v_user_id::TEXT THEN
                RAISE EXCEPTION
                    'Unauthorized storage object ownership for path: %',
                    v_url;
            END IF;

            v_seen_urls := pg_catalog.array_append(v_seen_urls, v_url);
            v_new_rows := v_new_rows || pg_catalog.jsonb_build_object(
                'url', v_url,
                'display_order', v_target_order
            );
        END IF;
    END LOOP;

    SELECT COALESCE(pg_catalog.array_agg(pi.id ORDER BY pi.id), ARRAY[]::UUID[])
    INTO v_deselected_ids
    FROM public.product_images pi
    WHERE pi.product_id = p_product_id
      AND NOT (pi.id = ANY(v_retained_ids));

    IF p_deleted_ids IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM pg_catalog.unnest(p_deleted_ids) AS d(id)
            WHERE d.id = ANY(v_retained_ids)
        ) THEN
            RAISE EXCEPTION 'An image cannot be both retained and deleted.';
        END IF;

        IF (
            SELECT COALESCE(pg_catalog.array_agg(DISTINCT d.id ORDER BY d.id), ARRAY[]::UUID[])
            FROM pg_catalog.unnest(p_deleted_ids) AS d(id)
        ) IS DISTINCT FROM v_deselected_ids THEN
            RAISE EXCEPTION 'Deleted image list does not match deselected product images.';
        END IF;
    END IF;

    IF pg_catalog.array_length(v_deselected_ids, 1) IS NOT NULL THEN
        SELECT COALESCE(pg_catalog.array_agg(DISTINCT pi.url), ARRAY[]::TEXT[])
        INTO v_candidate_orphan_urls
        FROM public.product_images pi
        WHERE pi.product_id = p_product_id
          AND pi.id = ANY(v_deselected_ids)
          AND pi.url IS NOT NULL
          AND pg_catalog.btrim(pi.url) <> '';

        DELETE FROM public.product_images pi
        WHERE pi.product_id = p_product_id
          AND pi.id = ANY(v_deselected_ids);
    END IF;

    IF pg_catalog.jsonb_array_length(v_order_updates) > 0 THEN
        UPDATE public.product_images pi
        SET display_order = upd.display_order
        FROM pg_catalog.jsonb_to_recordset(v_order_updates) AS upd(id UUID, display_order INTEGER)
        WHERE pi.id = upd.id
          AND pi.product_id = p_product_id
          AND pi.display_order IS DISTINCT FROM upd.display_order;
    END IF;

    v_effective_alt := COALESCE(NULLIF(pg_catalog.btrim(p_alt_text), ''), v_product.name);
    IF pg_catalog.jsonb_array_length(v_new_rows) > 0 THEN
        INSERT INTO public.product_images (product_id, url, alt_text, display_order)
        SELECT p_product_id, ins.url, v_effective_alt, ins.display_order
        FROM pg_catalog.jsonb_to_recordset(v_new_rows) AS ins(url TEXT, display_order INTEGER);
    END IF;

    IF pg_catalog.array_length(v_candidate_orphan_urls, 1) IS NOT NULL THEN
        SELECT COALESCE(pg_catalog.array_agg(c.url ORDER BY c.url), ARRAY[]::TEXT[])
        INTO v_orphan_paths
        FROM pg_catalog.unnest(v_candidate_orphan_urls) AS c(url)
        WHERE NOT EXISTS (
            SELECT 1 FROM public.product_images pi
            WHERE pi.url = c.url
        );
    END IF;

    SELECT COALESCE(
        pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object('id', pi.id, 'url', pi.url, 'display_order', pi.display_order)
            ORDER BY pi.display_order ASC, pi.id ASC
        ),
        '[]'::jsonb
    )
    INTO v_result_images
    FROM public.product_images pi
    WHERE pi.product_id = p_product_id;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'product_id', p_product_id,
        'images', v_result_images,
        'candidate_orphan_paths', pg_catalog.to_jsonb(v_orphan_paths)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.replace_product_images(UUID, TEXT, JSONB, JSONB, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replace_product_images(UUID, TEXT, JSONB, JSONB, UUID[]) TO authenticated;

-- ============================================================
-- 2. INTEGRATION TESTS USING TEMPORARY FIXTURES
-- ============================================================

DO $$
DECLARE
    v_admin_id UUID := gen_random_uuid();
    v_customer_id UUID := gen_random_uuid();
    v_category_id UUID;
    v_prod_a_id UUID;
    v_prod_b_id UUID;
    v_img_a1_id UUID;
    v_img_a2_id UUID;
    v_img_a3_id UUID;
    v_img_b1_id UUID;
    v_prod_c_id UUID;
    v_var_c_id UUID;
    v_img_c1_id UUID;
    v_img_b2_dup_id UUID;
    v_res JSONB;
    v_del_res JSONB;
    v_count INTEGER;
    v_url TEXT;
    v_order INTEGER;
    v_nonexistent_uuid UUID := '11111111-1111-4111-8111-111111111111';
    v_shared_url TEXT := 'shared-fixture-0023/shared-bangle.jpg';
BEGIN
    -- 2A. Verify privilege surface and direct client write prevention
    IF has_function_privilege('anon', 'public.replace_product_images(uuid, text, jsonb, jsonb, uuid[])', 'EXECUTE') THEN
        RAISE EXCEPTION 'Security test failed: anon must not have EXECUTE on replace_product_images.';
    END IF;

    IF NOT has_function_privilege('authenticated', 'public.replace_product_images(uuid, text, jsonb, jsonb, uuid[])', 'EXECUTE') THEN
        RAISE EXCEPTION 'Security test failed: authenticated must have EXECUTE on replace_product_images.';
    END IF;

    IF has_table_privilege('authenticated', 'public.product_images', 'INSERT')
       OR has_table_privilege('authenticated', 'public.product_images', 'UPDATE')
       OR has_table_privilege('authenticated', 'public.product_images', 'DELETE')
       OR has_table_privilege('authenticated', 'public.product_images', 'TRUNCATE')
       OR has_table_privilege('anon', 'public.product_images', 'INSERT')
       OR has_table_privilege('anon', 'public.product_images', 'UPDATE')
       OR has_table_privilege('anon', 'public.product_images', 'DELETE')
       OR has_table_privilege('anon', 'public.product_images', 'TRUNCATE')
       OR has_any_column_privilege('authenticated', 'public.product_images', 'INSERT, UPDATE')
       OR has_any_column_privilege('anon', 'public.product_images', 'INSERT, UPDATE') THEN
        RAISE EXCEPTION 'Security test failed: direct client write or TRUNCATE privileges remain on public.product_images.';
    END IF;

    IF NOT has_table_privilege('anon', 'public.product_images', 'SELECT')
       OR NOT has_table_privilege('authenticated', 'public.product_images', 'SELECT')
       OR NOT has_table_privilege('service_role', 'public.product_images', 'INSERT') THEN
        RAISE EXCEPTION 'Expected SELECT for anon/authenticated and INSERT for service_role must be preserved.';
    END IF;

    -- 2B. Create temporary admin, customer, category, products, and image fixtures
    INSERT INTO auth.users (id, aud, role, email)
    VALUES
        (v_admin_id, 'authenticated', 'authenticated', 'test-admin-0023@example.invalid'),
        (v_customer_id, 'authenticated', 'authenticated', 'test-customer-0023@example.invalid');

    INSERT INTO public.admin_users (id) VALUES (v_admin_id);

    INSERT INTO public.categories (slug, title, is_active)
    VALUES ('test-0023-cat', 'Test 0023 Category', true)
    RETURNING id INTO v_category_id;

    INSERT INTO public.products (
        category_id, name, slug, sku, price, stock_quantity, is_active, product_type
    ) VALUES
        (v_category_id, 'Test 0023 Product A', 'test-0023-a', 'TEST-0023-A', 100.00, 0, false, 'simple'),
        (v_category_id, 'Test 0023 Product B', 'test-0023-b', 'TEST-0023-B', 120.00, 0, true, 'simple'),
        (v_category_id, 'Test 0023 Product C Delete', 'test-0023-c', 'TEST-0023-C', 90.00, 0, false, 'simple');

    SELECT id INTO v_prod_a_id FROM public.products WHERE slug = 'test-0023-a';
    SELECT id INTO v_prod_b_id FROM public.products WHERE slug = 'test-0023-b';
    SELECT id INTO v_prod_c_id FROM public.products WHERE slug = 'test-0023-c';

    INSERT INTO public.product_variants (product_id, sku, price, stock_quantity, is_default, is_active)
    VALUES (v_prod_c_id, 'TEST-0023-C', 90.00, 0, true, false)
    RETURNING id INTO v_var_c_id;

    -- Insert legacy/draft retained references directly under privileged session setup
    INSERT INTO public.product_images (product_id, url, alt_text, display_order)
    VALUES (v_prod_a_id, 'draft-legacy-session/old-primary.jpg', 'Test A', 0)
    RETURNING id INTO v_img_a1_id;

    INSERT INTO public.product_images (product_id, url, alt_text, display_order)
    VALUES (v_prod_a_id, v_shared_url, 'Test A', 1)
    RETURNING id INTO v_img_a2_id;

    INSERT INTO public.product_images (product_id, url, alt_text, display_order)
    VALUES (v_prod_a_id, v_prod_a_id::TEXT || '/22222222-2222-4222-8222-222222222222.png', 'Test A', 2)
    RETURNING id INTO v_img_a3_id;

    INSERT INTO public.product_images (product_id, url, alt_text, display_order)
    VALUES (v_prod_b_id, v_shared_url, 'Test B', 0)
    RETURNING id INTO v_img_b1_id;

    INSERT INTO public.product_images (product_id, url, alt_text, display_order)
    VALUES (v_prod_b_id, v_shared_url, 'Test B Duplicate URL', 1)
    RETURNING id INTO v_img_b2_dup_id;

    INSERT INTO public.product_images (product_id, url, alt_text, display_order)
    VALUES (v_prod_c_id, v_prod_c_id::TEXT || '/33333333-3333-4333-8333-333333333333.webp', 'Test C', 0)
    RETURNING id INTO v_img_c1_id;

    -- 2C. Non-admin authorization rejection and direct-write rejection
    PERFORM set_config('request.jwt.claim.sub', v_customer_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_customer_id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;

    BEGIN
        PERFORM public.replace_product_images(
            v_prod_a_id,
            'Test A',
            jsonb_build_array(jsonb_build_object('is_new', false, 'id', v_img_a1_id)),
            jsonb_build_array(
                jsonb_build_object('id', v_img_a1_id, 'display_order', 0),
                jsonb_build_object('id', v_img_a2_id, 'display_order', 1),
                jsonb_build_object('id', v_img_a3_id, 'display_order', 2)
            ),
            ARRAY[v_img_a2_id, v_img_a3_id]
        );
        RAISE EXCEPTION 'Expected unauthorized error for non-admin replace_product_images.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Unauthorized:%' THEN RAISE; END IF;
    END;

    -- Switch to Admin and confirm direct INSERT / UPDATE / DELETE / TRUNCATE on product_images are ALSO blocked
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;

    BEGIN
        INSERT INTO public.product_images (product_id, url, alt_text, display_order)
        VALUES (v_prod_a_id, 'bypass/attempt.jpg', 'Bypass', 9);
        RAISE EXCEPTION 'Expected direct authenticated INSERT into product_images to fail.';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        UPDATE public.product_images SET display_order = 99 WHERE id = v_img_a1_id;
        RAISE EXCEPTION 'Expected direct authenticated UPDATE on product_images to fail.';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        DELETE FROM public.product_images WHERE id = v_img_a1_id;
        RAISE EXCEPTION 'Expected direct authenticated DELETE on product_images to fail.';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        EXECUTE 'TRUNCATE TABLE public.product_images';
        RAISE EXCEPTION 'Expected direct authenticated TRUNCATE on product_images to fail.';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    -- 2D. Stale expected image snapshot rejection
    BEGIN
        PERFORM public.replace_product_images(
            v_prod_a_id,
            'Test A',
            jsonb_build_array(
                jsonb_build_object('is_new', false, 'id', v_img_a1_id),
                jsonb_build_object('is_new', false, 'id', v_img_a2_id)
            ),
            '[]'::jsonb, -- stale empty snapshot
            ARRAY[v_img_a3_id]
        );
        RAISE EXCEPTION 'Expected stale expected image snapshot to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Stale image edit:%' THEN RAISE; END IF;
    END;

    -- 2E. Existing image ID preservation + primary image + display_order update + legacy draft-* preservation
    v_res := public.replace_product_images(
        v_prod_a_id,
        'Test A',
        jsonb_build_array(
            jsonb_build_object('is_new', false, 'id', v_img_a3_id),
            jsonb_build_object('is_new', false, 'id', v_img_a1_id),
            jsonb_build_object('is_new', false, 'id', v_img_a2_id)
        ),
        jsonb_build_array(
            jsonb_build_object('id', v_img_a1_id, 'display_order', 0),
            jsonb_build_object('id', v_img_a2_id, 'display_order', 1),
            jsonb_build_object('id', v_img_a3_id, 'display_order', 2)
        ),
        ARRAY[]::UUID[]
    );

    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Expected admin reorder of existing images to succeed.';
    END IF;

    SELECT display_order INTO v_order FROM public.product_images WHERE id = v_img_a3_id;
    IF v_order IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'Expected promoted primary image % to have display_order 0, got %.', v_img_a3_id, v_order;
    END IF;

    SELECT display_order, url INTO v_order, v_url FROM public.product_images WHERE id = v_img_a1_id;
    IF v_order IS DISTINCT FROM 1 OR v_url IS DISTINCT FROM 'draft-legacy-session/old-primary.jpg' THEN
        RAISE EXCEPTION 'Expected retained legacy draft image ID and path preserved at order 1, got order=% url=%.', v_order, v_url;
    END IF;

    -- 2F. Maximum image count (> 10) rejection
    BEGIN
        PERFORM public.replace_product_images(
            v_prod_a_id,
            'Test A',
            (
                SELECT jsonb_agg(jsonb_build_object('is_new', false, 'id', v_img_a3_id))
                FROM generate_series(1, 11)
            ),
            jsonb_build_array(
                jsonb_build_object('id', v_img_a3_id, 'display_order', 0),
                jsonb_build_object('id', v_img_a1_id, 'display_order', 1),
                jsonb_build_object('id', v_img_a2_id, 'display_order', 2)
            ),
            ARRAY[]::UUID[]
        );
        RAISE EXCEPTION 'Expected >10 image list to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE '%at most 10 images%' THEN RAISE; END IF;
    END;

    -- 2G. Duplicate existing image ID and duplicate image URL reference rejection
    BEGIN
        PERFORM public.replace_product_images(
            v_prod_a_id,
            'Test A',
            jsonb_build_array(
                jsonb_build_object('is_new', false, 'id', v_img_a3_id),
                jsonb_build_object('is_new', false, 'id', v_img_a3_id)
            ),
            jsonb_build_array(
                jsonb_build_object('id', v_img_a3_id, 'display_order', 0),
                jsonb_build_object('id', v_img_a1_id, 'display_order', 1),
                jsonb_build_object('id', v_img_a2_id, 'display_order', 2)
            ),
            ARRAY[v_img_a1_id, v_img_a2_id]
        );
        RAISE EXCEPTION 'Expected duplicate existing image ID to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Duplicate existing image ID%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.replace_product_images(
            v_prod_b_id,
            'Test B',
            jsonb_build_array(
                jsonb_build_object('is_new', false, 'id', v_img_b1_id),
                jsonb_build_object('is_new', false, 'id', v_img_b2_dup_id)
            ),
            jsonb_build_array(
                jsonb_build_object('id', v_img_b1_id, 'display_order', 0),
                jsonb_build_object('id', v_img_b2_dup_id, 'display_order', 1)
            ),
            ARRAY[]::UUID[]
        );
        RAISE EXCEPTION 'Expected duplicate image URL reference to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Duplicate image reference in desired list:%' THEN RAISE; END IF;
    END;

    -- 2H. Foreign existing image ID and foreign/non-canonical Storage path rejection
    BEGIN
        PERFORM public.replace_product_images(
            v_prod_a_id,
            'Test A',
            jsonb_build_array(
                jsonb_build_object('is_new', false, 'id', v_img_b1_id)
            ),
            jsonb_build_array(
                jsonb_build_object('id', v_img_a3_id, 'display_order', 0),
                jsonb_build_object('id', v_img_a1_id, 'display_order', 1),
                jsonb_build_object('id', v_img_a2_id, 'display_order', 2)
            ),
            ARRAY[v_img_a1_id, v_img_a2_id, v_img_a3_id]
        );
        RAISE EXCEPTION 'Expected foreign product image ID to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE '%does not belong to product%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.replace_product_images(
            v_prod_a_id,
            'Test A',
            jsonb_build_array(
                jsonb_build_object('is_new', true, 'url', v_prod_b_id::TEXT || '/' || v_nonexistent_uuid::TEXT || '.jpg')
            ),
            jsonb_build_array(
                jsonb_build_object('id', v_img_a3_id, 'display_order', 0),
                jsonb_build_object('id', v_img_a1_id, 'display_order', 1),
                jsonb_build_object('id', v_img_a2_id, 'display_order', 2)
            ),
            ARRAY[v_img_a1_id, v_img_a2_id, v_img_a3_id]
        );
        RAISE EXCEPTION 'Expected foreign product Storage path to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Foreign or non-product image path rejected:%' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.replace_product_images(
            v_prod_a_id,
            'Test A',
            jsonb_build_array(
                jsonb_build_object('is_new', true, 'url', v_prod_a_id::TEXT || '/non-uuid-name.jpg')
            ),
            jsonb_build_array(
                jsonb_build_object('id', v_img_a3_id, 'display_order', 0),
                jsonb_build_object('id', v_img_a1_id, 'display_order', 1),
                jsonb_build_object('id', v_img_a2_id, 'display_order', 2)
            ),
            ARRAY[v_img_a1_id, v_img_a2_id, v_img_a3_id]
        );
        RAISE EXCEPTION 'Expected non-canonical filename to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'New image filename must use exact canonical UUID.%' THEN RAISE; END IF;
    END;

    -- 2I. Nonexistent Storage object rejection + Trigger-induced mid-replacement DB failure -> Atomic rollback verification
    -- Keep nonexistent Storage object rejection and verify all original row fields (id, url, alt_text, display_order) remain unchanged.
    BEGIN
        PERFORM public.replace_product_images(
            v_prod_a_id,
            'Test A',
            jsonb_build_array(
                jsonb_build_object('is_new', false, 'id', v_img_a3_id),
                jsonb_build_object('is_new', true, 'url', v_prod_a_id::TEXT || '/' || v_nonexistent_uuid::TEXT || '.jpg')
            ),
            jsonb_build_array(
                jsonb_build_object('id', v_img_a3_id, 'display_order', 0),
                jsonb_build_object('id', v_img_a1_id, 'display_order', 1),
                jsonb_build_object('id', v_img_a2_id, 'display_order', 2)
            ),
            ARRAY[v_img_a1_id, v_img_a2_id]
        );
        RAISE EXCEPTION 'Expected nonexistent storage.objects path to be rejected.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Image object does not exist in product-images storage:%' THEN RAISE; END IF;
    END;

    -- Now force a controlled DB mutation failure AFTER DELETE of v_img_a1_id has executed inside replace_product_images
    RESET ROLE;
    EXECUTE $ddl$
        CREATE FUNCTION public.test_0023_abort_mid_replacement()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        AS $trig$
        BEGIN
            IF pg_catalog.current_setting('test.phase0023_force_update_fail', true) = 'true' THEN
                RAISE EXCEPTION 'Simulated mid-replacement DB mutation failure';
            END IF;
            RETURN NEW;
        END;
        $trig$;
    $ddl$;
    EXECUTE 'CREATE TRIGGER test_0023_abort_mid_replacement_trg BEFORE UPDATE ON public.product_images FOR EACH ROW EXECUTE FUNCTION public.test_0023_abort_mid_replacement()';

    PERFORM set_config('test.phase0023_force_update_fail', 'true', true);
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;

    BEGIN
        PERFORM public.replace_product_images(
            v_prod_a_id,
            'Test A',
            jsonb_build_array(
                jsonb_build_object('is_new', false, 'id', v_img_a2_id),
                jsonb_build_object('is_new', false, 'id', v_img_a3_id)
            ),
            jsonb_build_array(
                jsonb_build_object('id', v_img_a3_id, 'display_order', 0),
                jsonb_build_object('id', v_img_a1_id, 'display_order', 1),
                jsonb_build_object('id', v_img_a2_id, 'display_order', 2)
            ),
            ARRAY[v_img_a1_id]
        );
        RAISE EXCEPTION 'Expected simulated mid-replacement DB failure to abort replace_product_images.';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'Simulated mid-replacement DB mutation failure%' THEN RAISE; END IF;
    END;

    RESET ROLE;
    PERFORM set_config('test.phase0023_force_update_fail', 'false', true);
    EXECUTE 'DROP TRIGGER test_0023_abort_mid_replacement_trg ON public.product_images';
    EXECUTE 'DROP FUNCTION public.test_0023_abort_mid_replacement()';

    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;

    SELECT COUNT(*) INTO v_count FROM public.product_images WHERE product_id = v_prod_a_id;
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'Atomic failure invariant violated: expected 3 preserved rows on Product A, found %.', v_count;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.product_images
        WHERE id = v_img_a3_id
          AND product_id = v_prod_a_id
          AND url = v_prod_a_id::TEXT || '/22222222-2222-4222-8222-222222222222.png'
          AND alt_text = 'Test A'
          AND display_order = 0
    ) OR NOT EXISTS (
        SELECT 1 FROM public.product_images
        WHERE id = v_img_a1_id
          AND product_id = v_prod_a_id
          AND url = 'draft-legacy-session/old-primary.jpg'
          AND alt_text = 'Test A'
          AND display_order = 1
    ) OR NOT EXISTS (
        SELECT 1 FROM public.product_images
        WHERE id = v_img_a2_id
          AND product_id = v_prod_a_id
          AND url = v_shared_url
          AND alt_text = 'Test A'
          AND display_order = 2
    ) THEN
        RAISE EXCEPTION 'Atomic failure invariant violated: original image ID, URL, alt_text, or display_order changed after rolled-back replacement.';
    END IF;

    -- 2J. Shared image reference preservation when removing shared + unique images, and removing all images
    -- Remove v_img_a2_id (shared with Product B) and v_img_a1_id (unique legacy path) while retaining v_img_a3_id
    v_res := public.replace_product_images(
        v_prod_a_id,
        'Test A',
        jsonb_build_array(
            jsonb_build_object('is_new', false, 'id', v_img_a3_id)
        ),
        jsonb_build_array(
            jsonb_build_object('id', v_img_a3_id, 'display_order', 0),
            jsonb_build_object('id', v_img_a1_id, 'display_order', 1),
            jsonb_build_object('id', v_img_a2_id, 'display_order', 2)
        ),
        ARRAY[v_img_a1_id, v_img_a2_id]
    );

    -- Shared path must NOT appear in candidate_orphan_paths; unique deleted path must appear
    IF (v_res->'candidate_orphan_paths') @> to_jsonb(v_shared_url) THEN
        RAISE EXCEPTION 'Shared image path % was incorrectly flagged as candidate orphan.', v_shared_url;
    END IF;
    IF NOT ((v_res->'candidate_orphan_paths') @> to_jsonb('draft-legacy-session/old-primary.jpg'::TEXT)) THEN
        RAISE EXCEPTION 'Expected unshared removed image path to be reported in candidate_orphan_paths.';
    END IF;

    SELECT COUNT(*) INTO v_count FROM public.product_images WHERE id = v_img_b1_id;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected shared image reference on Product B to remain intact.';
    END IF;

    -- Remove remaining image (removing all product images)
    v_res := public.replace_product_images(
        v_prod_a_id,
        'Test A',
        '[]'::jsonb,
        jsonb_build_array(jsonb_build_object('id', v_img_a3_id, 'display_order', 0)),
        ARRAY[v_img_a3_id]
    );

    SELECT COUNT(*) INTO v_count FROM public.product_images WHERE product_id = v_prod_a_id;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected all images removed for Product A, found %.', v_count;
    END IF;
    IF NOT ((v_res->'candidate_orphan_paths') @> to_jsonb(v_prod_a_id::TEXT || '/22222222-2222-4222-8222-222222222222.png')) THEN
        RAISE EXCEPTION 'Expected removed product image path in candidate_orphan_paths when removing all images.';
    END IF;

    -- 2K. Existing product permanent deletion compatibility (0021 delete_product_permanently)
    v_del_res := public.delete_product_permanently(v_prod_c_id);
    IF (v_del_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Expected delete_product_permanently to remain compatible with 0023 privilege hardening.';
    END IF;

    SELECT COUNT(*) INTO v_count FROM public.product_images WHERE product_id = v_prod_c_id;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected product_images rows for deleted Product C to be removed.';
    END IF;

    IF NOT ((v_del_res->'orphan_image_paths') @> to_jsonb(v_prod_c_id::TEXT || '/33333333-3333-4333-8333-333333333333.webp')) THEN
        RAISE EXCEPTION 'Expected delete_product_permanently to report orphan image paths cleanly.';
    END IF;

    RESET ROLE;
    RAISE NOTICE 'ALL 0023 INTEGRATION ASSERTIONS PASSED CLEANLY (rolling back fixtures).';
END
$$;

ROLLBACK;
