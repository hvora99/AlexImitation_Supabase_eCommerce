BEGIN;

-- Existing admin_id remains the historical actor ID for compatibility.
-- actor_type distinguishes customer-initiated events from administrator actions.
ALTER TABLE public.order_status_history
    ADD COLUMN actor_type TEXT NOT NULL DEFAULT 'admin' CHECK (actor_type IN ('admin', 'customer')),
    ADD COLUMN request_event JSONB;
COMMENT ON COLUMN public.order_status_history.admin_id IS
    'Legacy actor ID column. Interpret together with actor_type; customer events do not imply administrator privileges.';

-- 1. Cancellation Requests
CREATE TABLE public.cancellation_requests (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
    customer_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    reason TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(reason)) BETWEEN 1 AND 1000),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    rejection_reason TEXT CHECK (pg_catalog.char_length(pg_catalog.btrim(rejection_reason)) <= 1000),
    admin_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
    admin_notes TEXT CHECK (pg_catalog.char_length(pg_catalog.btrim(admin_notes)) <= 1000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    resolved_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX idx_unique_active_cancellation ON public.cancellation_requests (order_id) WHERE status = 'pending';
CREATE TRIGGER update_cancellation_requests_updated_at BEFORE UPDATE ON public.cancellation_requests
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
ALTER TABLE public.cancellation_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own cancellation requests" ON public.cancellation_requests FOR SELECT TO authenticated
USING (customer_id = auth.uid());
CREATE POLICY "Admins can view all cancellation requests" ON public.cancellation_requests FOR SELECT TO authenticated
USING (public.is_admin(auth.uid()) IS TRUE);

REVOKE ALL ON TABLE public.cancellation_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT (id, order_id, customer_id, reason, status, rejection_reason, created_at, updated_at, resolved_at) ON TABLE public.cancellation_requests TO authenticated;
GRANT SELECT ON TABLE public.cancellation_requests TO service_role;

-- 2. Return Requests
CREATE TABLE public.return_requests (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
    customer_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    reason TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(reason)) BETWEEN 1 AND 1000),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'received')),
    condition TEXT CHECK (condition IN ('sellable', 'damaged')),
    rejection_reason TEXT CHECK (pg_catalog.char_length(pg_catalog.btrim(rejection_reason)) <= 1000),
    admin_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
    admin_notes TEXT CHECK (pg_catalog.char_length(pg_catalog.btrim(admin_notes)) <= 1000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    resolved_at TIMESTAMPTZ,
    CONSTRAINT return_condition_check CHECK ((status = 'received' AND condition IS NOT NULL) OR (status <> 'received' AND condition IS NULL))
);
CREATE UNIQUE INDEX idx_unique_active_return ON public.return_requests (order_id) WHERE status IN ('pending', 'approved');
CREATE TRIGGER update_return_requests_updated_at BEFORE UPDATE ON public.return_requests
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
ALTER TABLE public.return_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own return requests" ON public.return_requests FOR SELECT TO authenticated
USING (customer_id = auth.uid());
CREATE POLICY "Admins can view all return requests" ON public.return_requests FOR SELECT TO authenticated
USING (public.is_admin(auth.uid()) IS TRUE);

REVOKE ALL ON TABLE public.return_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT (id, order_id, customer_id, reason, status, condition, rejection_reason, created_at, updated_at, resolved_at) ON TABLE public.return_requests TO authenticated;
GRANT SELECT ON TABLE public.return_requests TO service_role;

-- 3. Refunds
CREATE TABLE public.refunds (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
    payment_id UUID NOT NULL REFERENCES public.razorpay_payments(id) ON DELETE RESTRICT,
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    reason TEXT NOT NULL CHECK (reason IN ('cancellation', 'return')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'reconciliation_required')),
    razorpay_refund_id TEXT UNIQUE,
    admin_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    resolved_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX idx_unique_refund_per_payment ON public.refunds (payment_id);
CREATE TRIGGER update_refunds_updated_at BEFORE UPDATE ON public.refunds
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own refunds" ON public.refunds FOR SELECT TO authenticated
USING (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = refunds.order_id AND o.profile_id = auth.uid()));
CREATE POLICY "Admins can view all refunds" ON public.refunds FOR SELECT TO authenticated
USING (public.is_admin(auth.uid()) IS TRUE);

REVOKE ALL ON TABLE public.refunds FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT (id, order_id, payment_id, amount_paise, reason, status, created_at, updated_at, resolved_at) ON TABLE public.refunds TO authenticated;
GRANT SELECT ON TABLE public.refunds TO service_role;

-- Protected internal helpers. The caller must already hold the order row lock.
CREATE FUNCTION public.assert_return_delivery(p_order_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.order_shipments s
        WHERE s.order_id = p_order_id AND s.status = 'delivered'
          AND s.delivered_at IS NOT NULL AND s.delivered_at >= s.shipped_at) THEN
        RAISE EXCEPTION 'Delivered shipment evidence is required.';
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.assert_return_delivery(UUID) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.restore_full_order_inventory(p_order_id UUID, p_movement_type TEXT, p_actor UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_parent UUID;
    v_item public.order_items%ROWTYPE;
    v_variant public.product_variants%ROWTYPE;
    v_new_stock INTEGER;
BEGIN
    -- NULL movement type means a damaged complete return: validate historical
    -- deductions, but make no inventory mutation. No partial restoration here.
    IF p_movement_type IS NOT NULL AND p_movement_type NOT IN ('cancellation_restore', 'return') THEN
        RAISE EXCEPTION 'Invalid restoration movement type.';
    END IF;
    PERFORM public.assert_shipping_fulfillment(p_order_id);
    IF EXISTS (SELECT 1 FROM public.inventory_movements m
        WHERE m.reference_id = p_order_id AND m.reference_type = 'order'
          AND m.movement_type IN ('cancellation_restore', 'return')) THEN
        RAISE EXCEPTION 'Inventory has already been restored for this order.';
    END IF;
    IF p_movement_type IS NULL THEN RETURN; END IF;
    -- Match the existing 0008/0010/0011 lock hierarchy: all parents, then variants.
    FOR v_parent IN SELECT DISTINCT product_id FROM public.order_items
        WHERE order_id = p_order_id ORDER BY 1 LOOP
        PERFORM 1 FROM public.products WHERE id = v_parent FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Original product is unavailable; manual review required.'; END IF;
    END LOOP;
    FOR v_item IN SELECT * FROM public.order_items WHERE order_id = p_order_id ORDER BY variant_id LOOP
        PERFORM 1 FROM public.product_variants
        WHERE id = v_item.variant_id AND product_id = v_item.product_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Original variant is unavailable; manual review required.'; END IF;
    END LOOP;
    FOR v_item IN SELECT * FROM public.order_items WHERE order_id = p_order_id ORDER BY variant_id LOOP
        SELECT * INTO STRICT v_variant FROM public.product_variants WHERE id = v_item.variant_id;
        IF v_variant.sku IS DISTINCT FROM v_item.variant_sku_snapshot
           OR v_variant.attributes IS DISTINCT FROM v_item.variant_attributes_snapshot THEN
            RAISE EXCEPTION 'Variant identity changed; manual inventory review required.';
        END IF;
        IF v_variant.stock_quantity::BIGINT + v_item.quantity > 2147483647 THEN
            RAISE EXCEPTION 'Stock limit exceeded.';
        END IF;
        v_new_stock := v_variant.stock_quantity + v_item.quantity;
        UPDATE public.product_variants SET stock_quantity = v_new_stock,
            updated_at = pg_catalog.clock_timestamp() WHERE id = v_variant.id;
        IF v_variant.is_default THEN
            UPDATE public.products SET stock_quantity = v_new_stock,
                updated_at = pg_catalog.clock_timestamp() WHERE id = v_variant.product_id;
        END IF;
        INSERT INTO public.inventory_movements(variant_id, movement_type, quantity,
            quantity_before, quantity_after, reference_type, reference_id, notes, created_by)
        VALUES (v_variant.id, p_movement_type, v_item.quantity, v_variant.stock_quantity,
            v_new_stock, 'order', p_order_id,
            CASE WHEN p_movement_type = 'return' THEN 'Received sellable return' ELSE 'Approved cancellation' END,
            p_actor);
    END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.restore_full_order_inventory(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;

-- 4. Customer Request Cancellation RPC
CREATE FUNCTION public.request_cancellation(
    p_order_id UUID,
    p_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_customer_id UUID := auth.uid();
    v_order public.orders%ROWTYPE;
BEGIN
    IF v_customer_id IS NULL THEN RAISE EXCEPTION 'Unauthorized'; END IF;
    IF p_order_id IS NULL THEN RAISE EXCEPTION 'Order ID is required.'; END IF;
    IF p_reason IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_reason)) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Reason must contain 1–1000 characters.'; END IF;

    -- Lock the order
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Order not found.'; END IF;
    IF v_order.profile_id IS DISTINCT FROM v_customer_id THEN RAISE EXCEPTION 'Unauthorized.'; END IF;

    IF v_order.status = 'pending' AND v_order.payment_status = 'pending'
       AND v_order.reconciliation_status = 'none' AND v_order.idempotency_key IS NOT NULL THEN
        -- Unpaid checkout cancellation
        PERFORM public.release_reservation(p_order_id);

        -- Get the updated status
        SELECT * INTO STRICT v_order FROM public.orders WHERE id = p_order_id;
        IF v_order.status NOT IN ('cancelled', 'expired') THEN RAISE EXCEPTION 'Unexpected reservation release status.'; END IF;

        INSERT INTO public.order_status_history (order_id, previous_status, new_status, admin_id, notes, actor_type, request_event)
        VALUES (v_order.id, 'pending', v_order.status, v_customer_id, 'Customer cancelled unpaid checkout.', 'customer',
            pg_catalog.jsonb_build_object('type','unpaid_cancellation','reason',pg_catalog.btrim(p_reason)));

        RETURN pg_catalog.jsonb_build_object('success', true, 'status', v_order.status);
    ELSIF v_order.status IN ('confirmed', 'processing', 'packed') AND v_order.payment_status = 'captured' THEN
        IF v_order.reconciliation_status <> 'none' THEN
            RAISE EXCEPTION 'Order requires reconciliation and cannot be cancelled by customer.';
        END IF;

        IF EXISTS (SELECT 1 FROM public.order_shipments WHERE order_id = p_order_id) THEN
             RAISE EXCEPTION 'Cannot cancel after shipment process has started.';
        END IF;

        PERFORM public.assert_shipping_fulfillment(p_order_id);

        IF EXISTS (SELECT 1 FROM public.cancellation_requests WHERE order_id = p_order_id AND status = 'pending') THEN
            RAISE EXCEPTION 'A cancellation request is already pending.';
        END IF;

        INSERT INTO public.cancellation_requests (order_id, customer_id, reason)
        VALUES (p_order_id, v_customer_id, pg_catalog.btrim(p_reason));

        INSERT INTO public.order_status_history (order_id, previous_status, new_status, admin_id, notes, actor_type)
        VALUES (v_order.id, v_order.status, v_order.status, v_customer_id, 'Customer requested cancellation.', 'customer');

        RETURN pg_catalog.jsonb_build_object('success', true, 'status', 'pending_approval');
    ELSE
        RAISE EXCEPTION 'Order cannot be cancelled in its current status: %', v_order.status;
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.request_cancellation(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_cancellation(UUID, TEXT) TO authenticated;

-- 5. Customer Request Return RPC
CREATE FUNCTION public.request_return(
    p_order_id UUID,
    p_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_customer_id UUID := auth.uid();
    v_order public.orders%ROWTYPE;
BEGIN
    IF v_customer_id IS NULL THEN RAISE EXCEPTION 'Unauthorized'; END IF;
    IF p_order_id IS NULL THEN RAISE EXCEPTION 'Order ID is required.'; END IF;
    IF p_reason IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_reason)) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Reason must contain 1–1000 characters.'; END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Order not found.'; END IF;
    IF v_order.profile_id IS DISTINCT FROM v_customer_id THEN RAISE EXCEPTION 'Unauthorized.'; END IF;

    IF v_order.status <> 'delivered' THEN
        RAISE EXCEPTION 'Order must be delivered to request a return.';
    END IF;

    PERFORM public.assert_shipping_fulfillment(p_order_id);
    PERFORM public.assert_return_delivery(p_order_id);

    IF EXISTS (SELECT 1 FROM public.return_requests WHERE order_id = p_order_id AND status IN ('pending', 'approved')) THEN
        RAISE EXCEPTION 'An active return request already exists.';
    END IF;

    INSERT INTO public.return_requests (order_id, customer_id, reason)
    VALUES (p_order_id, v_customer_id, pg_catalog.btrim(p_reason));

    INSERT INTO public.order_status_history (order_id, previous_status, new_status, admin_id, notes, actor_type)
    VALUES (v_order.id, v_order.status, v_order.status, v_customer_id, 'Customer requested return.', 'customer');

    RETURN pg_catalog.jsonb_build_object('success', true, 'status', 'pending_approval');
END;
$$;
REVOKE ALL ON FUNCTION public.request_return(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_return(UUID, TEXT) TO authenticated;

-- 6. Admin Process Cancellation RPC
CREATE FUNCTION public.admin_process_cancellation(
    p_request_id UUID,
    p_approve BOOLEAN,
    p_rejection_reason TEXT,
    p_notes TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID := auth.uid();
    v_req public.cancellation_requests%ROWTYPE;
    v_order public.orders%ROWTYPE;
    v_order_id UUID;
    v_payment public.razorpay_payments%ROWTYPE;
    v_rejection TEXT := NULLIF(pg_catalog.btrim(p_rejection_reason), '');
    v_notes TEXT := NULLIF(pg_catalog.btrim(p_notes), '');
BEGIN
    IF v_admin_id IS NULL OR public.is_admin(v_admin_id) IS NOT TRUE THEN RAISE EXCEPTION 'Unauthorized'; END IF;
    IF p_request_id IS NULL THEN RAISE EXCEPTION 'Request ID is required.'; END IF;
    IF p_approve IS NULL THEN RAISE EXCEPTION 'Approval flag is required.'; END IF;
    IF NOT p_approve AND v_rejection IS NULL THEN RAISE EXCEPTION 'Rejection reason is required when rejecting.'; END IF;
    IF pg_catalog.char_length(v_rejection) > 1000 OR pg_catalog.char_length(v_notes) > 1000 THEN
        RAISE EXCEPTION 'Notes and rejection reason must not exceed 1000 characters.';
    END IF;

    SELECT order_id INTO v_order_id FROM public.cancellation_requests WHERE id = p_request_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Request not found.'; END IF;

    -- 1. Lock order
    SELECT * INTO v_order FROM public.orders WHERE id = v_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Order not found.'; END IF;

    -- 2. Lock request
    SELECT * INTO v_req FROM public.cancellation_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND OR v_req.order_id IS DISTINCT FROM v_order.id
       OR v_req.customer_id IS DISTINCT FROM v_order.profile_id THEN
        RAISE EXCEPTION 'Request or order ownership changed.';
    END IF;
    IF v_req.status <> 'pending' THEN RAISE EXCEPTION 'Request is already %.', v_req.status; END IF;

    IF p_approve AND (v_order.status NOT IN ('confirmed', 'processing', 'packed')
        OR EXISTS (SELECT 1 FROM public.order_shipments WHERE order_id = v_order.id)) THEN
        RAISE EXCEPTION 'Cancellation approval requires a confirmed, processing or packed order without shipment.';
    END IF;

    IF p_approve AND v_order.reconciliation_status <> 'none' THEN
        RAISE EXCEPTION 'Cannot approve cancellation for unresolved reconciliation orders.';
    END IF;

    IF NOT p_approve THEN
        UPDATE public.cancellation_requests
        SET status = 'rejected', admin_id = v_admin_id, rejection_reason = v_rejection, admin_notes = v_notes, resolved_at = pg_catalog.clock_timestamp(), updated_at = pg_catalog.clock_timestamp()
        WHERE id = p_request_id;

        INSERT INTO public.order_status_history (order_id, previous_status, new_status, admin_id, notes)
        VALUES (v_order.id, v_order.status, v_order.status, v_admin_id, COALESCE(v_notes, 'Cancellation request rejected.'));

        RETURN pg_catalog.jsonb_build_object('success', true, 'status', 'rejected');
    END IF;

    PERFORM public.assert_shipping_fulfillment(v_order.id);

    SELECT * INTO v_payment FROM public.razorpay_payments
    WHERE order_id = v_order.id AND razorpay_payment_id = v_order.successful_payment_id
      AND razorpay_order_id = v_order.razorpay_order_id AND status = 'captured'
      AND fulfillment_outcome = 'fulfilled' AND verified_at IS NOT NULL
      AND currency = 'INR' AND amount_paise = (v_order.total_amount * 100)::BIGINT;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Verified captured payment not found for order.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.refunds WHERE payment_id = v_payment.id) THEN
        RAISE EXCEPTION 'Refund record already exists for this payment.';
    END IF;

    PERFORM public.restore_full_order_inventory(v_order.id, 'cancellation_restore', v_admin_id);

    UPDATE public.orders SET status = 'cancelled', updated_at = pg_catalog.clock_timestamp() WHERE id = v_order.id;

    INSERT INTO public.order_status_history (order_id, previous_status, new_status, admin_id, notes, request_event)
    VALUES (v_order.id, v_order.status, 'cancelled', v_admin_id, COALESCE(v_notes, 'Cancellation approved.'),
        pg_catalog.jsonb_build_object('type','cancellation_approved','request_id',p_request_id,'refund_status','pending','payment_id',v_payment.id,'amount_paise',v_payment.amount_paise));

    INSERT INTO public.refunds (order_id, payment_id, amount_paise, reason, status, admin_id)
    VALUES (v_order.id, v_payment.id, v_payment.amount_paise, 'cancellation', 'pending', v_admin_id);

    UPDATE public.cancellation_requests
    SET status = 'approved', admin_id = v_admin_id, admin_notes = v_notes, resolved_at = pg_catalog.clock_timestamp(), updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_request_id;

    RETURN pg_catalog.jsonb_build_object('success', true, 'status', 'approved');
END;
$$;
REVOKE ALL ON FUNCTION public.admin_process_cancellation(UUID, BOOLEAN, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_process_cancellation(UUID, BOOLEAN, TEXT, TEXT) TO authenticated;

-- 7. Admin Process Return Request RPC
CREATE FUNCTION public.admin_process_return_request(
    p_request_id UUID,
    p_approve BOOLEAN,
    p_rejection_reason TEXT,
    p_notes TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID := auth.uid();
    v_req public.return_requests%ROWTYPE;
    v_order public.orders%ROWTYPE;
    v_order_id UUID;
    v_rejection TEXT := NULLIF(pg_catalog.btrim(p_rejection_reason), '');
    v_notes TEXT := NULLIF(pg_catalog.btrim(p_notes), '');
BEGIN
    IF v_admin_id IS NULL OR public.is_admin(v_admin_id) IS NOT TRUE THEN RAISE EXCEPTION 'Unauthorized'; END IF;
    IF p_request_id IS NULL THEN RAISE EXCEPTION 'Request ID is required.'; END IF;
    IF p_approve IS NULL THEN RAISE EXCEPTION 'Approval flag is required.'; END IF;
    IF NOT p_approve AND v_rejection IS NULL THEN RAISE EXCEPTION 'Rejection reason is required when rejecting.'; END IF;
    IF pg_catalog.char_length(v_rejection) > 1000 OR pg_catalog.char_length(v_notes) > 1000 THEN
        RAISE EXCEPTION 'Notes and rejection reason must not exceed 1000 characters.';
    END IF;

    SELECT order_id INTO v_order_id FROM public.return_requests WHERE id = p_request_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Request not found.'; END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = v_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Order not found.'; END IF;

    SELECT * INTO v_req FROM public.return_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND OR v_req.order_id IS DISTINCT FROM v_order.id
       OR v_req.customer_id IS DISTINCT FROM v_order.profile_id THEN
        RAISE EXCEPTION 'Request or order ownership changed.';
    END IF;
    IF v_req.status <> 'pending' THEN RAISE EXCEPTION 'Request is already %.', v_req.status; END IF;

    IF p_approve THEN
        IF v_order.status <> 'delivered' THEN RAISE EXCEPTION 'Order must be delivered.'; END IF;
        PERFORM public.assert_shipping_fulfillment(v_order.id);
        PERFORM public.assert_return_delivery(v_order.id);
    END IF;

    UPDATE public.return_requests
    SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
        admin_id = v_admin_id,
        rejection_reason = v_rejection,
        admin_notes = v_notes,
        resolved_at = CASE WHEN NOT p_approve THEN pg_catalog.clock_timestamp() ELSE NULL END,
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_request_id;

    INSERT INTO public.order_status_history (order_id, previous_status, new_status, admin_id, notes, request_event)
    VALUES (v_order.id, v_order.status, v_order.status, v_admin_id, COALESCE(v_notes, CASE WHEN p_approve THEN 'Return request approved.' ELSE 'Return request rejected.' END),
        pg_catalog.jsonb_build_object('type',CASE WHEN p_approve THEN 'return_approved' ELSE 'return_rejected' END,'request_id',p_request_id));

    RETURN pg_catalog.jsonb_build_object('success', true, 'status', CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_process_return_request(UUID, BOOLEAN, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_process_return_request(UUID, BOOLEAN, TEXT, TEXT) TO authenticated;

-- 8. Admin Receive Return RPC
CREATE FUNCTION public.admin_receive_return(
    p_request_id UUID,
    p_condition TEXT,
    p_notes TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID := auth.uid();
    v_req public.return_requests%ROWTYPE;
    v_order public.orders%ROWTYPE;
    v_order_id UUID;
    v_payment public.razorpay_payments%ROWTYPE;
    v_notes TEXT := NULLIF(pg_catalog.btrim(p_notes), '');
BEGIN
    IF v_admin_id IS NULL OR public.is_admin(v_admin_id) IS NOT TRUE THEN RAISE EXCEPTION 'Unauthorized'; END IF;
    IF p_request_id IS NULL THEN RAISE EXCEPTION 'Request ID is required.'; END IF;
    IF p_condition IS NULL OR p_condition NOT IN ('sellable', 'damaged') THEN RAISE EXCEPTION 'Condition must be sellable or damaged for a complete return.'; END IF;
    IF pg_catalog.char_length(v_notes) > 1000 THEN RAISE EXCEPTION 'Notes must not exceed 1000 characters.'; END IF;

    SELECT order_id INTO v_order_id FROM public.return_requests WHERE id = p_request_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Request not found.'; END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = v_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Order not found.'; END IF;

    SELECT * INTO v_req FROM public.return_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND OR v_req.order_id IS DISTINCT FROM v_order.id
       OR v_req.customer_id IS DISTINCT FROM v_order.profile_id THEN
        RAISE EXCEPTION 'Request or order ownership changed.';
    END IF;
    IF v_req.status <> 'approved' THEN RAISE EXCEPTION 'Return request must be approved first.'; END IF;

    IF v_order.status <> 'delivered' THEN RAISE EXCEPTION 'Order must be delivered.'; END IF;

    PERFORM public.assert_shipping_fulfillment(v_order.id);
    PERFORM public.assert_return_delivery(v_order.id);

    SELECT * INTO v_payment FROM public.razorpay_payments
    WHERE order_id = v_order.id AND razorpay_payment_id = v_order.successful_payment_id
      AND razorpay_order_id = v_order.razorpay_order_id AND status = 'captured'
      AND fulfillment_outcome = 'fulfilled' AND verified_at IS NOT NULL
      AND currency = 'INR' AND amount_paise = (v_order.total_amount * 100)::BIGINT;
    IF NOT FOUND THEN RAISE EXCEPTION 'Verified captured payment not found for order.'; END IF;

    IF EXISTS (SELECT 1 FROM public.refunds WHERE payment_id = v_payment.id) THEN
        RAISE EXCEPTION 'Refund record already exists for this payment.';
    END IF;

    PERFORM public.restore_full_order_inventory(v_order.id,
        CASE WHEN p_condition = 'sellable' THEN 'return' ELSE NULL END, v_admin_id);

    INSERT INTO public.refunds (order_id, payment_id, amount_paise, reason, status, admin_id)
    VALUES (v_order.id, v_payment.id, v_payment.amount_paise, 'return', 'pending', v_admin_id);

    UPDATE public.return_requests
    SET status = 'received', condition = p_condition, admin_id = v_admin_id, admin_notes = v_notes, resolved_at = pg_catalog.clock_timestamp(), updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_request_id;

    UPDATE public.orders SET status = 'returned', updated_at = pg_catalog.clock_timestamp() WHERE id = v_order.id;

    INSERT INTO public.order_status_history (order_id, previous_status, new_status, admin_id, notes, request_event)
    VALUES (v_order.id, v_order.status, 'returned', v_admin_id, COALESCE(v_notes, 'Received return in ' || p_condition || ' condition.'),
        pg_catalog.jsonb_build_object('type','return_received','request_id',p_request_id,'condition',p_condition,'refund_status','pending','payment_id',v_payment.id,'amount_paise',v_payment.amount_paise));

    RETURN pg_catalog.jsonb_build_object('success', true, 'status', 'received', 'condition', p_condition);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_receive_return(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_receive_return(UUID, TEXT, TEXT) TO authenticated;

-- 9. Admin Process Refund RPC
CREATE FUNCTION public.admin_process_refund(
    p_refund_id UUID,
    p_action TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'Refund processing is disabled until Phase 14.';
END;
$$;
REVOKE ALL ON FUNCTION public.admin_process_refund(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
-- Intentionally no execution grant until actual provider integration.

-- 10. Verify Refund Completion RPC (Prepared for Phase 14)
CREATE FUNCTION public.verify_refund_completion(
    p_refund_id UUID,
    p_razorpay_refund_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    -- Reserved for Phase 14 Webhook Processing
    RAISE EXCEPTION 'Refund verification is reserved for Phase 14 automated webhooks.';
END;
$$;
REVOKE ALL ON FUNCTION public.verify_refund_completion(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
-- Intentionally no execution grant until actual provider integration.

COMMIT;
