BEGIN;

-- Phase 10: one manual shipment per order, no stock or payment writes.
CREATE TABLE public.order_shipments (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    order_id UUID UNIQUE NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
    courier_company TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(courier_company)) BETWEEN 1 AND 150),
    tracking_number TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(tracking_number)) BETWEEN 1 AND 150),
    tracking_url TEXT CHECK (tracking_url IS NULL OR (
        pg_catalog.char_length(tracking_url) <= 2048
        AND tracking_url ~ '^https?://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?([/?#][^[:space:][:cntrl:]]*)?$'
        AND pg_catalog.strpos(tracking_url, pg_catalog.chr(92)) = 0
    )),
    estimated_delivery_date DATE,
    status TEXT NOT NULL CHECK (status IN ('shipped', 'delivered')),
    shipped_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    delivered_at TIMESTAMPTZ,
    admin_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    CHECK ((status = 'shipped' AND delivered_at IS NULL)
        OR (status = 'delivered' AND delivered_at IS NOT NULL AND delivered_at >= shipped_at))
);
-- UNIQUE(order_id) already supplies the order lookup index.
CREATE TRIGGER update_order_shipments_updated_at BEFORE UPDATE ON public.order_shipments
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.order_shipments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own shipments" ON public.order_shipments FOR SELECT TO authenticated
USING (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_shipments.order_id AND o.profile_id = auth.uid()));
CREATE POLICY "Admins can view shipments" ON public.order_shipments FOR SELECT TO authenticated
USING (public.is_admin(auth.uid()) IS TRUE);
REVOKE ALL ON TABLE public.order_shipments FROM PUBLIC, anon, authenticated, service_role;
-- Customers and administrators share authenticated role. Omit internal actor ID
-- from direct API reads; admins can see actors in order_status_history.
GRANT SELECT (id, order_id, courier_company, tracking_number, tracking_url,
    estimated_delivery_date, status, shipped_at, delivered_at, created_at, updated_at)
    ON TABLE public.order_shipments TO authenticated;
GRANT SELECT ON TABLE public.order_shipments TO service_role;

-- Keep the original and corrected shipment details in protected admin history.
ALTER TABLE public.order_status_history
    ADD COLUMN shipment_before JSONB,
    ADD COLUMN shipment_after JSONB;

-- Internal helper: caller must already hold the order row lock. Same evidence
-- as deployed 0012; no checks against current catalog stock or active flags.
CREATE FUNCTION public.assert_shipping_fulfillment(p_order_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_order public.orders%ROWTYPE;
    v_item_count BIGINT;
BEGIN
    SELECT * INTO STRICT v_order FROM public.orders WHERE id = p_order_id;
    IF v_order.payment_status IS DISTINCT FROM 'captured'
       OR v_order.reconciliation_status IS DISTINCT FROM 'none'
       OR v_order.idempotency_key IS NULL
       OR v_order.successful_payment_id IS NULL
       OR v_order.razorpay_order_id IS NULL
       OR v_order.razorpay_init_status IS DISTINCT FROM 'ready' THEN
        RAISE EXCEPTION 'Order is not eligible for fulfillment.';
    END IF;

    -- Require the actual successful payment recorded by finalize_payment in 0011.
    IF NOT EXISTS (
        SELECT 1 FROM public.razorpay_payments p
        WHERE p.order_id = v_order.id
          AND p.razorpay_payment_id = v_order.successful_payment_id
          AND p.razorpay_order_id = v_order.razorpay_order_id
          AND p.status = 'captured'
          AND p.fulfillment_outcome = 'fulfilled'
          AND p.verified_at IS NOT NULL
          AND p.currency = 'INR'
          AND p.amount_paise = (v_order.total_amount * 100)::BIGINT
    ) THEN
        RAISE EXCEPTION 'Verified fulfilled payment not found.';
    END IF;

    SELECT COUNT(*) INTO v_item_count FROM public.order_items WHERE order_id = v_order.id;
    IF v_item_count = 0
       OR EXISTS (SELECT 1 FROM public.order_items i WHERE i.order_id = v_order.id
                  AND (i.variant_id IS NULL OR i.quantity <= 0))
       OR EXISTS (SELECT 1 FROM public.order_items i WHERE i.order_id = v_order.id
                  GROUP BY i.variant_id HAVING COUNT(*) <> 1)
       OR v_item_count <> (SELECT COUNT(*) FROM public.inventory_reservations r WHERE r.order_id = v_order.id)
       OR EXISTS (
           SELECT 1 FROM public.order_items i
           WHERE i.order_id = v_order.id AND NOT EXISTS (
               SELECT 1 FROM public.inventory_reservations r
               WHERE r.order_id = i.order_id AND r.variant_id = i.variant_id
                 AND r.quantity = i.quantity AND r.status = 'consumed'
           )
       ) THEN
        RAISE EXCEPTION 'Order has incomplete or inconsistent consumed reservations.';
    END IF;

    -- Validate historical deduction evidence, not present-day stock or catalog state.
    IF v_item_count <> (
        SELECT COUNT(*) FROM public.inventory_movements m
        WHERE m.reference_type = 'order' AND m.reference_id = v_order.id
          AND m.movement_type = 'reservation_consumed'
    ) OR EXISTS (
        SELECT 1 FROM public.order_items i WHERE i.order_id = v_order.id
        AND 1 <> (
            SELECT COUNT(*) FROM public.inventory_movements m
            WHERE m.reference_type = 'order' AND m.reference_id = v_order.id
              AND m.movement_type = 'reservation_consumed'
              AND m.variant_id = i.variant_id AND m.quantity = -i.quantity
        )
    ) THEN
        RAISE EXCEPTION 'Order has incomplete or inconsistent inventory deduction history.';
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.assert_shipping_fulfillment(UUID) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.admin_create_shipment(
    p_order_id UUID,
    p_expected_status TEXT,
    p_courier_company TEXT,
    p_tracking_number TEXT,
    p_tracking_url TEXT DEFAULT NULL,
    p_estimated_delivery_date DATE DEFAULT NULL,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_order public.orders%ROWTYPE;
    v_shipment public.order_shipments%ROWTYPE;
    v_admin_id UUID := auth.uid();
    v_notes TEXT := NULLIF(pg_catalog.btrim(p_notes), '');
    v_courier TEXT := NULLIF(pg_catalog.btrim(p_courier_company), '');
    v_tracking TEXT := NULLIF(pg_catalog.btrim(p_tracking_number), '');
    v_url TEXT := NULLIF(pg_catalog.btrim(p_tracking_url), '');
BEGIN
    IF v_admin_id IS NULL OR public.is_admin(v_admin_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized';
    END IF;
    IF p_order_id IS NULL OR p_expected_status IS NULL THEN
        RAISE EXCEPTION 'Order ID and expected status are required.';
    END IF;
    IF pg_catalog.char_length(v_notes) > 1000 THEN
        RAISE EXCEPTION 'Notes must not exceed 1000 characters.';
    END IF;
    IF v_courier IS NULL OR v_tracking IS NULL
       OR pg_catalog.char_length(v_courier) > 150 OR pg_catalog.char_length(v_tracking) > 150
       OR v_courier ~ '[[:cntrl:]]' OR v_tracking ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION 'Courier and tracking number must be 1–150 characters without control characters.';
    END IF;
    IF v_url IS NOT NULL AND (pg_catalog.char_length(v_url) > 2048
       OR v_url !~ '^https?://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?([/?#][^[:space:][:cntrl:]]*)?$'
       OR pg_catalog.strpos(v_url, pg_catalog.chr(92)) <> 0) THEN
        RAISE EXCEPTION 'Tracking URL must be an absolute HTTP/HTTPS URL without credentials, whitespace or backslashes.';
    END IF;
    -- Coordinate with 0010–0012 and future cancellation: order first.
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Order not found.'; END IF;
    IF v_order.status IS DISTINCT FROM p_expected_status THEN
        RAISE EXCEPTION 'Order status has changed (stale expected status).';
    END IF;
    IF v_order.status <> 'packed' THEN
        RAISE EXCEPTION 'Order must be packed to transition to shipped.';
    END IF;
    PERFORM public.assert_shipping_fulfillment(p_order_id);
    IF EXISTS (SELECT 1 FROM public.order_shipments WHERE order_id = p_order_id) THEN
        RAISE EXCEPTION 'Shipment already exists for this order.';
    END IF;
    INSERT INTO public.order_shipments (order_id, courier_company, tracking_number,
        tracking_url, estimated_delivery_date, status, admin_id)
    VALUES (p_order_id, v_courier, v_tracking, v_url, p_estimated_delivery_date, 'shipped', v_admin_id)
    RETURNING * INTO v_shipment;
    UPDATE public.orders SET status = 'shipped', updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_order_id;
    INSERT INTO public.order_status_history (order_id, previous_status, new_status, admin_id, notes, shipment_after)
    VALUES (p_order_id, v_order.status, 'shipped', v_admin_id, v_notes, pg_catalog.to_jsonb(v_shipment));
    RETURN pg_catalog.jsonb_build_object('success', true, 'order_id', p_order_id, 'new_status', 'shipped');
END;
$$;

CREATE FUNCTION public.admin_update_shipment_details(
    p_order_id UUID,
    p_expected_status TEXT,
    p_courier_company TEXT,
    p_tracking_number TEXT,
    p_tracking_url TEXT DEFAULT NULL,
    p_estimated_delivery_date DATE DEFAULT NULL,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_order public.orders%ROWTYPE;
    v_shipment public.order_shipments%ROWTYPE;
    v_admin_id UUID := auth.uid();
    v_notes TEXT := NULLIF(pg_catalog.btrim(p_notes), '');
    v_courier TEXT := NULLIF(pg_catalog.btrim(p_courier_company), '');
    v_tracking TEXT := NULLIF(pg_catalog.btrim(p_tracking_number), '');
    v_url TEXT := NULLIF(pg_catalog.btrim(p_tracking_url), '');
    v_after public.order_shipments%ROWTYPE;
BEGIN
    IF v_admin_id IS NULL OR public.is_admin(v_admin_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized';
    END IF;
    IF p_order_id IS NULL OR p_expected_status IS NULL THEN
        RAISE EXCEPTION 'Order ID and expected status are required.';
    END IF;
    IF pg_catalog.char_length(v_notes) > 1000 THEN
        RAISE EXCEPTION 'Notes must not exceed 1000 characters.';
    END IF;
    IF v_courier IS NULL OR v_tracking IS NULL
       OR pg_catalog.char_length(v_courier) > 150 OR pg_catalog.char_length(v_tracking) > 150
       OR v_courier ~ '[[:cntrl:]]' OR v_tracking ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION 'Courier and tracking number must be 1–150 characters without control characters.';
    END IF;
    IF v_url IS NOT NULL AND (pg_catalog.char_length(v_url) > 2048
       OR v_url !~ '^https?://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?([/?#][^[:space:][:cntrl:]]*)?$'
       OR pg_catalog.strpos(v_url, pg_catalog.chr(92)) <> 0) THEN
        RAISE EXCEPTION 'Tracking URL must be an absolute HTTP/HTTPS URL without credentials, whitespace or backslashes.';
    END IF;
    -- Coordinate with 0010–0012 and future cancellation: order first.
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Order not found.'; END IF;
    IF v_order.status IS DISTINCT FROM p_expected_status THEN
        RAISE EXCEPTION 'Order status has changed (stale expected status).';
    END IF;
    IF v_order.status NOT IN ('shipped', 'delivered') THEN
        RAISE EXCEPTION 'Order must be shipped or delivered to update tracking.';
    END IF;
    PERFORM public.assert_shipping_fulfillment(p_order_id);
    SELECT * INTO v_shipment FROM public.order_shipments WHERE order_id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Shipment not found for this order.'; END IF;
    IF v_shipment.status IS DISTINCT FROM v_order.status THEN
        RAISE EXCEPTION 'Shipment and order status are inconsistent.';
    END IF;
    IF v_shipment.courier_company IS NOT DISTINCT FROM v_courier
       AND v_shipment.tracking_number IS NOT DISTINCT FROM v_tracking
       AND v_shipment.tracking_url IS NOT DISTINCT FROM v_url
       AND v_shipment.estimated_delivery_date IS NOT DISTINCT FROM p_estimated_delivery_date THEN
        RETURN pg_catalog.jsonb_build_object('success', true, 'order_id', p_order_id, 'replayed', true);
    END IF;
    UPDATE public.order_shipments SET courier_company = v_courier, tracking_number = v_tracking,
        tracking_url = v_url, estimated_delivery_date = p_estimated_delivery_date,
        updated_at = pg_catalog.clock_timestamp()
    WHERE order_id = p_order_id RETURNING * INTO v_after;
    INSERT INTO public.order_status_history (order_id, previous_status, new_status, admin_id, notes, shipment_before, shipment_after)
    VALUES (p_order_id, v_order.status, v_order.status, v_admin_id,
        COALESCE(v_notes, 'Updated tracking details'), pg_catalog.to_jsonb(v_shipment), pg_catalog.to_jsonb(v_after));
    RETURN pg_catalog.jsonb_build_object('success', true, 'order_id', p_order_id, 'replayed', false);
END;
$$;

CREATE FUNCTION public.admin_mark_delivered(
    p_order_id UUID,
    p_expected_status TEXT,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_order public.orders%ROWTYPE;
    v_shipment public.order_shipments%ROWTYPE;
    v_admin_id UUID := auth.uid();
    v_notes TEXT := NULLIF(pg_catalog.btrim(p_notes), '');
    v_after public.order_shipments%ROWTYPE;
BEGIN
    IF v_admin_id IS NULL OR public.is_admin(v_admin_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized';
    END IF;
    IF p_order_id IS NULL OR p_expected_status IS NULL THEN
        RAISE EXCEPTION 'Order ID and expected status are required.';
    END IF;
    IF pg_catalog.char_length(v_notes) > 1000 THEN
        RAISE EXCEPTION 'Notes must not exceed 1000 characters.';
    END IF;
    -- Coordinate with 0010–0012 and future cancellation: order first.
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Order not found.'; END IF;
    IF v_order.status IS DISTINCT FROM p_expected_status THEN
        RAISE EXCEPTION 'Order status has changed (stale expected status).';
    END IF;
    IF v_order.status <> 'shipped' THEN
        RAISE EXCEPTION 'Order must be shipped to transition to delivered.';
    END IF;
    PERFORM public.assert_shipping_fulfillment(p_order_id);
    SELECT * INTO v_shipment FROM public.order_shipments WHERE order_id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Shipment not found for this order.'; END IF;
    IF v_shipment.status IS DISTINCT FROM v_order.status THEN
        RAISE EXCEPTION 'Shipment and order status are inconsistent.';
    END IF;
    UPDATE public.order_shipments SET status = 'delivered', delivered_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE order_id = p_order_id RETURNING * INTO v_after;
    UPDATE public.orders SET status = 'delivered', updated_at = pg_catalog.clock_timestamp() WHERE id = p_order_id;
    INSERT INTO public.order_status_history (order_id, previous_status, new_status, admin_id, notes, shipment_before, shipment_after)
    VALUES (p_order_id, v_order.status, 'delivered', v_admin_id, v_notes,
        pg_catalog.to_jsonb(v_shipment), pg_catalog.to_jsonb(v_after));
    RETURN pg_catalog.jsonb_build_object('success', true, 'order_id', p_order_id, 'new_status', 'delivered');
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_shipment(UUID, TEXT, TEXT, TEXT, TEXT, DATE, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_create_shipment(UUID, TEXT, TEXT, TEXT, TEXT, DATE, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.admin_update_shipment_details(UUID, TEXT, TEXT, TEXT, TEXT, DATE, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_update_shipment_details(UUID, TEXT, TEXT, TEXT, TEXT, DATE, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.admin_mark_delivered(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_mark_delivered(UUID, TEXT, TEXT) TO authenticated;

COMMIT;
