BEGIN;

-- 1. Test check constraints on product_variants
DO $$
DECLARE
    v_prod UUID;
    v_var UUID;
BEGIN
    INSERT INTO public.products (name, slug, product_type) VALUES ('Test Tax Product', 'test-tax-prod', 'simple') RETURNING id INTO v_prod;
    
    -- Valid insert
    INSERT INTO public.product_variants (product_id, sku, mrp, hsn_code, gst_rate) 
    VALUES (v_prod, 'TEST-SKU-999', 150.00, '9503', 18.00) RETURNING id INTO v_var;

    -- Valid private cost
    INSERT INTO public.product_variant_costs (variant_id, cost_price) VALUES (v_var, 100.00);

    -- Invalid mrp (negative)
    BEGIN
        UPDATE public.product_variants SET mrp = -10 WHERE id = v_var;
        RAISE EXCEPTION 'Should have failed on negative MRP';
    EXCEPTION WHEN check_violation THEN END;

    -- Invalid gst_rate (negative)
    BEGIN
        UPDATE public.product_variants SET gst_rate = -5 WHERE id = v_var;
        RAISE EXCEPTION 'Should have failed on negative GST rate';
    EXCEPTION WHEN check_violation THEN END;

    -- Invalid gst_rate (over 100)
    BEGIN
        UPDATE public.product_variants SET gst_rate = 105 WHERE id = v_var;
        RAISE EXCEPTION 'Should have failed on >100 GST rate';
    EXCEPTION WHEN check_violation THEN END;

    -- Invalid HSN (empty string)
    BEGIN
        UPDATE public.product_variants SET hsn_code = '   ' WHERE id = v_var;
        RAISE EXCEPTION 'Should have failed on empty HSN';
    EXCEPTION WHEN check_violation THEN END;

    -- Invalid cost (negative)
    BEGIN
        UPDATE public.product_variant_costs SET cost_price = -10 WHERE variant_id = v_var;
        RAISE EXCEPTION 'Should have failed on negative cost';
    EXCEPTION WHEN check_violation THEN END;

END;
$$;

ROLLBACK;
