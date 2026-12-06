BEGIN;

-- Prevent concurrent variant writes during validation and index replacement.
LOCK TABLE public.product_variants IN SHARE ROW EXCLUSIVE MODE;

-- Canonical comparison only: never change the stored display attributes.
-- Empty objects are valid for existing simple-product variants.
CREATE FUNCTION public.canonicalize_attributes(attrs JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
DECLARE
    v_pair RECORD;
    v_key TEXT;
    v_value TEXT;
    v_result JSONB := '{}'::JSONB;
    -- Whitespace characters trimmed by JavaScript String.trim().
    v_whitespace CONSTANT TEXT := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
    IF pg_catalog.jsonb_typeof(attrs) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Variant attributes must be a JSON object.' USING ERRCODE = '22023';
    END IF;

    FOR v_pair IN SELECT e.key, e.value FROM pg_catalog.jsonb_each(attrs) AS e
    LOOP
        IF pg_catalog.jsonb_typeof(v_pair.value) IS DISTINCT FROM 'string' THEN
            RAISE EXCEPTION 'Variant attribute values must be strings.' USING ERRCODE = '22023';
        END IF;

        v_key := pg_catalog.lower(pg_catalog.btrim(v_pair.key, v_whitespace));
        v_value := pg_catalog.lower(pg_catalog.btrim(v_pair.value #>> '{}', v_whitespace));

        IF v_key = '' OR v_value = '' THEN
            RAISE EXCEPTION 'Variant attribute names and values cannot be blank.' USING ERRCODE = '22023';
        END IF;
        IF v_result ? v_key THEN
            RAISE EXCEPTION 'Duplicate normalized attribute name: %', v_key USING ERRCODE = '22023';
        END IF;

        v_result := v_result || pg_catalog.jsonb_build_object(v_key, v_value);
    END LOOP;
    RETURN v_result;
END;
$$;

-- Sanity checks for the comparison semantics. No catalog data is changed.
DO $$
BEGIN
    IF public.canonicalize_attributes('{"Size":"Large","Color":"Gold"}'::JSONB)
       IS DISTINCT FROM public.canonicalize_attributes('{" color ":" GOLD ","size":"large"}'::JSONB) THEN
        RAISE EXCEPTION 'Canonical case/whitespace comparison failed.';
    END IF;
    IF public.canonicalize_attributes('{"a":"b|c:d"}'::JSONB)
       = public.canonicalize_attributes('{"a":"b","c":"d"}'::JSONB) THEN
        RAISE EXCEPTION 'Canonical structure comparison failed.';
    END IF;
    IF public.canonicalize_attributes('{}'::JSONB) IS DISTINCT FROM '{}'::JSONB THEN
        RAISE EXCEPTION 'Empty simple-product attributes must remain supported.';
    END IF;
    BEGIN
        PERFORM public.canonicalize_attributes('{"Size":"L","size":"M"}'::JSONB);
        RAISE EXCEPTION 'Duplicate attribute name validation failed.';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
    BEGIN
        PERFORM public.canonicalize_attributes('{"Color":"   "}'::JSONB);
        RAISE EXCEPTION 'Blank attribute validation failed.';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
END;
$$;

-- Abort on any invalid existing attributes, including inactive variants.
-- Do not automatically repair, delete, rename, or deactivate rows.
DO $$
DECLARE
    v_row RECORD;
    v_conflict RECORD;
BEGIN
    FOR v_row IN SELECT id, sku, attributes FROM public.product_variants ORDER BY id
    LOOP
        BEGIN
            IF public.canonicalize_attributes(v_row.attributes) IS NULL THEN
                RAISE EXCEPTION 'Attributes cannot be NULL.' USING ERRCODE = '22023';
            END IF;
        EXCEPTION WHEN SQLSTATE '22023' THEN
            RAISE EXCEPTION 'Invalid attributes on variant % (SKU %): %', v_row.id, v_row.sku, SQLERRM;
        END;
    END LOOP;

    SELECT v.product_id, public.canonicalize_attributes(v.attributes) AS canonical,
           pg_catalog.string_agg(v.sku, ', ' ORDER BY v.sku) AS skus
    INTO v_conflict
    FROM public.product_variants AS v
    WHERE v.is_active
    GROUP BY v.product_id, public.canonicalize_attributes(v.attributes)
    HAVING count(*) > 1
    ORDER BY v.product_id, public.canonicalize_attributes(v.attributes)
    LIMIT 1;

    IF FOUND THEN
        RAISE EXCEPTION 'Active duplicate variants: product %, attributes %, SKUs %. Resolve explicitly before migration.',
            v_conflict.product_id, v_conflict.canonical, v_conflict.skus;
    END IF;
END;
$$;

-- Validate attributes for all variants, even when inactive.
ALTER TABLE public.product_variants
ADD CONSTRAINT product_variants_canonical_attributes_valid
CHECK (public.canonicalize_attributes(attributes) IS NOT NULL);

-- Install the stronger active-only index before removing the previous one.
CREATE UNIQUE INDEX idx_product_variants_unique_canon_attributes
ON public.product_variants (product_id, public.canonicalize_attributes(attributes))
WHERE is_active = true;

DROP INDEX public.idx_product_variants_unique_attributes;

COMMIT;
