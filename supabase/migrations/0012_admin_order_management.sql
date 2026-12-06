BEGIN;

-- Phase 9: forward-only admin fulfillment operations. No stock/payment writes.
CREATE TABLE public.order_status_history (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
    previous_status TEXT,
    new_status TEXT NOT NULL,
    admin_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    notes TEXT CHECK (pg_catalog.char_length(notes) <= 1000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX idx_order_status_history_order_id
    ON public.order_status_history (order_id, created_at, id);

ALTER TABLE public.order_status_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins can view order status history" ON public.order_status_history
    FOR SELECT TO authenticated
    USING (public.is_admin(auth.uid()) IS TRUE);

-- Audit rows are appended by the protected RPC, not direct API writes.
REVOKE ALL ON TABLE public.order_status_history FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.order_status_history TO authenticated, service_role;

CREATE FUNCTION public.admin_update_order_status(
    p_order_id UUID,
    p_expected_status TEXT,
    p_new_status TEXT,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_order public.orders%ROWTYPE;
    v_admin_id UUID := auth.uid();
    v_history_id UUID;
    v_item_count BIGINT;
    v_notes TEXT := NULLIF(pg_catalog.btrim(p_notes), '');
BEGIN
    IF v_admin_id IS NULL OR public.is_admin(v_admin_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized';
    END IF;
    IF p_order_id IS NULL OR p_expected_status IS NULL OR p_new_status IS NULL THEN
        RAISE EXCEPTION 'Order ID, expected status and target status are required.';
    END IF;
    IF NOT ((p_expected_status = 'confirmed' AND p_new_status = 'processing')
         OR (p_expected_status = 'processing' AND p_new_status = 'packed')) THEN
        RAISE EXCEPTION 'Invalid fulfillment transition.';
    END IF;
    IF pg_catalog.char_length(v_notes) > 1000 THEN
        RAISE EXCEPTION 'Notes must not exceed 1000 characters.';
    END IF;

    -- Same order-first coordination as 0010/0011. This RPC does not change
    -- product stock, payments, ledger movements or reservation records.
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.';
    END IF;
    IF v_order.status IS DISTINCT FROM p_expected_status THEN
        RAISE EXCEPTION 'Order status changed. Refresh the order before retrying.';
    END IF;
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

    UPDATE public.orders SET status = p_new_status, updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_order.id;

    INSERT INTO public.order_status_history (order_id, previous_status, new_status, admin_id, notes)
    VALUES (v_order.id, v_order.status, p_new_status, v_admin_id, v_notes)
    RETURNING id INTO v_history_id;

    RETURN pg_catalog.jsonb_build_object('success', true, 'order_id', v_order.id,
        'previous_status', v_order.status, 'new_status', p_new_status, 'history_id', v_history_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_order_status(UUID, TEXT, TEXT, TEXT)
    FROM PUBLIC, anon, authenticated, service_role;
-- Use the signed-in admin session, so auth.uid() identifies the real administrator.
GRANT EXECUTE ON FUNCTION public.admin_update_order_status(UUID, TEXT, TEXT, TEXT) TO authenticated;

COMMIT;
