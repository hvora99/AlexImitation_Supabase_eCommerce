BEGIN;

-- ============================================================
-- 1. PRE-FLIGHT CHECKS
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

-- ============================================================
-- 2. PREVENT DIRECT AUTHENTICATED CLIENT MUTATIONS ON product_images
-- ============================================================
-- Keep public active image visibility policy intact.
-- Allow administrators read-only SELECT access for loading product editors.
-- Route all client/admin mutations exclusively through SECURITY DEFINER RPCs
-- (public.replace_product_images and public.delete_product_permanently).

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

-- ============================================================
-- 3. ATOMIC ADMIN RPC: public.replace_product_images
-- ============================================================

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
    -- 1. Authorize administrator before accessing or locking product records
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

    -- 2. Lock parent product first (consistent lock order across product RPCs)
    SELECT id, name
    INTO v_product
    FROM public.products
    WHERE id = p_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', p_product_id;
    END IF;

    -- 3. Lock existing product_images rows in deterministic ID order
    PERFORM 1
    FROM public.product_images pi
    WHERE pi.product_id = p_product_id
    ORDER BY pi.id
    FOR UPDATE;

    -- 4. Detect stale concurrent admin edits against expected snapshot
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

    -- 5. Validate desired image list, existing ownership, and real Storage backing for new paths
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

            -- Retained legacy/existing references are preserved verbatim without forcing conversion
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

            -- Enforce product-owned prefix and exact canonical RFC 4122 UUID filename
            IF v_segments[1] IS DISTINCT FROM p_product_id::TEXT THEN
                RAISE EXCEPTION 'Foreign or non-product image path rejected: %', v_url;
            END IF;

            IF v_segments[2] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$' THEN
                RAISE EXCEPTION 'New image filename must use exact canonical UUID.<jpg|png|webp> format: %', v_url;
            END IF;

            IF v_url = ANY(v_seen_urls) THEN
                RAISE EXCEPTION 'Duplicate image reference in desired list: %', v_url;
            END IF;

            -- Read-only validation against actual objects in storage.objects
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

    -- 6. Collect deselected existing image records and optionally cross-check p_deleted_ids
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

    -- Capture candidate URLs prior to deleting deselected rows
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

    -- 7. Update display_order on retained rows (preserving existing row IDs and legacy paths)
    IF pg_catalog.jsonb_array_length(v_order_updates) > 0 THEN
        UPDATE public.product_images pi
        SET display_order = upd.display_order
        FROM pg_catalog.jsonb_to_recordset(v_order_updates) AS upd(id UUID, display_order INTEGER)
        WHERE pi.id = upd.id
          AND pi.product_id = p_product_id
          AND pi.display_order IS DISTINCT FROM upd.display_order;
    END IF;

    -- 8. Insert new image references
    v_effective_alt := COALESCE(NULLIF(pg_catalog.btrim(p_alt_text), ''), v_product.name);
    IF pg_catalog.jsonb_array_length(v_new_rows) > 0 THEN
        INSERT INTO public.product_images (product_id, url, alt_text, display_order)
        SELECT p_product_id, ins.url, v_effective_alt, ins.display_order
        FROM pg_catalog.jsonb_to_recordset(v_new_rows) AS ins(url TEXT, display_order INTEGER);
    END IF;

    -- 9. Compute candidate orphan Storage paths AFTER deletes and inserts commit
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

COMMIT;
