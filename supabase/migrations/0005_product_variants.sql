BEGIN;

-- ============================================================
-- 1. PRE-FLIGHT CHECKS
-- ============================================================

DO $$
DECLARE
    invalid_record RECORD;
BEGIN
    IF to_regprocedure('public.is_admin(uuid)') IS NULL THEN
        RAISE EXCEPTION 'Required function public.is_admin(uuid) is missing.';
    END IF;

    IF to_regprocedure('public.update_updated_at_column()') IS NULL THEN
        RAISE EXCEPTION 'Required function public.update_updated_at_column() is missing.';
    END IF;

    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'product_variants') THEN
        RAISE EXCEPTION 'Table public.product_variants already exists.';
    END IF;

    -- Required products columns and compatible data types
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'id' AND data_type = 'uuid') THEN
        RAISE EXCEPTION 'Column public.products.id (uuid) is missing or incompatible.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'sku' AND data_type = 'text') THEN
        RAISE EXCEPTION 'Column public.products.sku (text) is missing or incompatible.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'price' AND data_type = 'numeric') THEN
        RAISE EXCEPTION 'Column public.products.price (numeric) is missing or incompatible.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'compare_at_price' AND data_type = 'numeric') THEN
        RAISE EXCEPTION 'Column public.products.compare_at_price (numeric) is missing or incompatible.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'stock_quantity' AND data_type = 'integer') THEN
        RAISE EXCEPTION 'Column public.products.stock_quantity (integer) is missing or incompatible.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'is_active' AND data_type = 'boolean') THEN
        RAISE EXCEPTION 'Column public.products.is_active (boolean) is missing or incompatible.';
    END IF;

    -- NULL or blank product SKUs
    IF EXISTS (SELECT 1 FROM public.products WHERE sku IS NULL OR TRIM(sku) = '') THEN
        RAISE EXCEPTION 'Data validation failed: One or more products have NULL or blank SKUs.';
    END IF;

    -- Duplicate existing product SKUs
    SELECT sku INTO invalid_record FROM public.products GROUP BY sku HAVING COUNT(*) > 1 LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'Data validation failed: Duplicate product SKU detected: %', invalid_record.sku;
    END IF;

    -- Negative product prices
    IF EXISTS (SELECT 1 FROM public.products WHERE price < 0) THEN
        RAISE EXCEPTION 'Data validation failed: One or more products have negative prices.';
    END IF;

    -- Negative compare_at_price values
    IF EXISTS (SELECT 1 FROM public.products WHERE compare_at_price < 0) THEN
        RAISE EXCEPTION 'Data validation failed: One or more products have negative compare_at_price values.';
    END IF;

    -- NULL or negative stock quantities
    IF EXISTS (SELECT 1 FROM public.products WHERE stock_quantity IS NULL OR stock_quantity < 0) THEN
        RAISE EXCEPTION 'Data validation failed: One or more products have NULL or negative stock_quantity values.';
    END IF;
END
$$;

-- ============================================================
-- 2. CREATE TABLE
-- ============================================================

CREATE TABLE public.product_variants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    sku TEXT NOT NULL UNIQUE CHECK (btrim(sku) <> ''),
    attributes JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(attributes) = 'object'),
    price NUMERIC NOT NULL CHECK (price >= 0),
    compare_at_price NUMERIC CHECK (compare_at_price >= 0),
    stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
    is_default BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- 3. INDEXES AND CONSTRAINTS
-- ============================================================

-- Partial unique index enforcing one default variant per product
CREATE UNIQUE INDEX idx_product_variants_one_default
ON public.product_variants (product_id)
WHERE is_default = true;

CREATE INDEX idx_product_variants_product_id ON public.product_variants(product_id);
CREATE INDEX idx_product_variants_sku ON public.product_variants(sku);
CREATE INDEX idx_product_variants_active_product ON public.product_variants(product_id) WHERE is_active = true;

-- ============================================================
-- 4. TRIGGERS
-- ============================================================

CREATE TRIGGER update_product_variants_updated_at
BEFORE UPDATE ON public.product_variants
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============================================================
-- 5. DATA MIGRATION
-- ============================================================

-- Lock products table during migration to ensure data consistency
LOCK TABLE public.products IN SHARE MODE;

INSERT INTO public.product_variants (
    product_id,
    sku,
    attributes,
    price,
    compare_at_price,
    stock_quantity,
    is_default,
    is_active
)
SELECT
    id,
    sku,
    '{}'::jsonb,
    price,
    compare_at_price,
    stock_quantity,
    true,
    is_active
FROM public.products;

-- ============================================================
-- 6. SKU GENERATOR ATTACHMENT
-- ============================================================

-- Note: We are NOT assigning a default generator (e.g., public.generate_next_sku())
-- to the product_variants.sku column here. Future variant SKU allocation must
-- happen through an explicitly authorized server-side operation to maintain
-- strict control and security. Migration 0004 remains completely unchanged.

-- ============================================================
-- 7. ROW LEVEL SECURITY (RLS)
-- ============================================================

ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public can view active product variants"
ON public.product_variants
FOR SELECT USING (
    is_active = true AND
    EXISTS (
        SELECT 1 FROM public.products
        WHERE products.id = product_variants.product_id
        AND products.is_active = true
    )
);

CREATE POLICY "Admins can manage product variants"
ON public.product_variants
FOR ALL
USING (public.is_admin(auth.uid()))
WITH CHECK (public.is_admin(auth.uid()));

COMMIT;

-- ============================================================
-- 8. VERIFICATION QUERIES
-- ============================================================

/*
-- 1. Existing product count
SELECT COUNT(*) FROM public.products;

-- 2. Default variant count
SELECT COUNT(*) FROM public.product_variants WHERE is_default = true;

-- 3. Products missing a default variant (should be 0)
SELECT COUNT(*)
FROM public.products p
LEFT JOIN public.product_variants v ON p.id = v.product_id AND v.is_default = true
WHERE v.id IS NULL;

-- 4. Products having multiple default variants (should be 0)
SELECT product_id, COUNT(*)
FROM public.product_variants
WHERE is_default = true
GROUP BY product_id
HAVING COUNT(*) > 1;

-- 5. SKU preservation comparison (should return 0 mismatches)
SELECT p.id, p.sku AS product_sku, v.sku AS variant_sku
FROM public.products p
JOIN public.product_variants v ON p.id = v.product_id AND v.is_default = true
WHERE p.sku <> v.sku;

-- 6. Price and compare-at-price preservation (should return 0 mismatches)
SELECT p.id
FROM public.products p
JOIN public.product_variants v ON p.id = v.product_id AND v.is_default = true
WHERE p.price <> v.price OR p.compare_at_price IS DISTINCT FROM v.compare_at_price;

-- 7. Stock preservation (should return 0 mismatches)
SELECT p.id
FROM public.products p
JOIN public.product_variants v ON p.id = v.product_id AND v.is_default = true
WHERE p.stock_quantity <> v.stock_quantity;

-- 8. RLS enabled and policies present
SELECT relname, relrowsecurity
FROM pg_class
WHERE relname = 'product_variants';

SELECT polname, polcmd, qual, with_check
FROM pg_policy
WHERE polrelid = 'public.product_variants'::regclass;

-- 9. Index and constraint verification
SELECT indexname, indexdef
FROM pg_indexes
WHERE tablename = 'product_variants';
*/
