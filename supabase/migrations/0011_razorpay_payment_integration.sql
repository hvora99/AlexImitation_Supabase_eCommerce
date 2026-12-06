BEGIN;

-- Migration 0011: backend-only Razorpay foundation, based on deployed 0010.
-- No external API call or public checkout enablement is performed by this file.
ALTER TABLE public.orders
    ADD COLUMN phone_snapshot TEXT,
    ADD COLUMN razorpay_order_id TEXT UNIQUE,
    ADD COLUMN successful_payment_id TEXT UNIQUE,
    ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (payment_status IN ('pending', 'captured')),
    ADD COLUMN reconciliation_status TEXT NOT NULL DEFAULT 'none'
        CHECK (reconciliation_status IN ('none', 'required', 'resolved')),
    ADD COLUMN razorpay_init_status TEXT NOT NULL DEFAULT 'not_started'
        CHECK (razorpay_init_status IN ('not_started', 'creating', 'unknown', 'ready')),
    ADD COLUMN razorpay_receipt TEXT UNIQUE,
    ADD COLUMN razorpay_init_started_at TIMESTAMPTZ,
    ADD CONSTRAINT orders_razorpay_init_association_check CHECK (
        (razorpay_init_status = 'ready') = (razorpay_order_id IS NOT NULL)
        AND (razorpay_init_status = 'not_started' OR razorpay_receipt IS NOT NULL)
    );

-- One row per actual provider payment; never reassign a payment to another order.
CREATE TABLE public.razorpay_payments (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
    razorpay_payment_id TEXT UNIQUE NOT NULL CHECK (pg_catalog.btrim(razorpay_payment_id) <> ''),
    razorpay_order_id TEXT NOT NULL CHECK (pg_catalog.btrim(razorpay_order_id) <> ''),
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
    status TEXT NOT NULL CHECK (status IN ('created', 'authorized', 'failed', 'captured')),
    error_code TEXT,
    error_description TEXT,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    fulfillment_outcome TEXT CHECK (fulfillment_outcome IN ('fulfilled', 'reconciliation_required')),
    reconciliation_reason TEXT,
    CHECK (fulfillment_outcome IS NULL OR status = 'captured')
);
CREATE INDEX idx_razorpay_payments_order_id ON public.razorpay_payments(order_id);
CREATE INDEX idx_razorpay_payments_rzp_order_id ON public.razorpay_payments(razorpay_order_id);

CREATE FUNCTION public.prevent_payment_regression() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
    IF NEW.order_id IS DISTINCT FROM OLD.order_id
       OR NEW.razorpay_payment_id IS DISTINCT FROM OLD.razorpay_payment_id
       OR NEW.razorpay_order_id IS DISTINCT FROM OLD.razorpay_order_id
       OR NEW.amount_paise IS DISTINCT FROM OLD.amount_paise
       OR NEW.currency IS DISTINCT FROM OLD.currency THEN
        RAISE EXCEPTION 'Payment identity and financial amount are immutable.';
    END IF;
    IF OLD.status = 'captured' AND NEW.status <> 'captured' THEN
        RAISE EXCEPTION 'Cannot regress captured payment status.';
    END IF;
    IF OLD.fulfillment_outcome IS NOT NULL AND
       (NEW.fulfillment_outcome IS DISTINCT FROM OLD.fulfillment_outcome OR
        NEW.reconciliation_reason IS DISTINCT FROM OLD.reconciliation_reason) THEN
        RAISE EXCEPTION 'Original payment processing outcome is immutable.';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER trg_prevent_payment_regression BEFORE UPDATE ON public.razorpay_payments
FOR EACH ROW EXECUTE FUNCTION public.prevent_payment_regression();

-- Duplicate event delivery and payment idempotency are separate concerns.
-- Store only a minimized event payload (IDs and event type), not the full gateway body.
CREATE TABLE public.razorpay_webhook_events (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    razorpay_event_id TEXT UNIQUE NOT NULL,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL CHECK (pg_catalog.jsonb_typeof(payload) = 'object'),
    processed_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (processed_status IN ('pending', 'processing', 'processed', 'failed', 'ignored')),
    processing_token UUID,
    processing_expires_at TIMESTAMPTZ,
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    processed_at TIMESTAMPTZ,
    CHECK ((processed_status = 'processing') =
           (processing_token IS NOT NULL AND processing_expires_at IS NOT NULL))
);
CREATE INDEX idx_rzp_webhooks_status ON public.razorpay_webhook_events(processed_status, processing_expires_at);
CREATE TRIGGER update_rzp_webhooks_updated_at BEFORE UPDATE ON public.razorpay_webhook_events
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.razorpay_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own razorpay payments" ON public.razorpay_payments FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.orders o WHERE o.id = razorpay_payments.order_id AND o.profile_id = auth.uid())
);
CREATE POLICY "Admins can view razorpay payments" ON public.razorpay_payments FOR SELECT TO authenticated
USING (public.is_admin(auth.uid()) IS TRUE);
ALTER TABLE public.razorpay_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.razorpay_payments, public.razorpay_webhook_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.razorpay_payments TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.razorpay_payments, public.razorpay_webhook_events TO service_role;

-- Only the first durable claim is allowed to issue POST /v1/orders.
-- Subsequent requests must recover by exact receipt lookup; no automatic new POST,
-- even if the first process died before sending the request. Manual resolution is
-- deliberately required for an unresolved attempt (fail closed rather than double charge).
-- Customer identity must be obtained from a verified session by the trusted backend.
CREATE FUNCTION public.claim_razorpay_order_initialization(
    p_internal_order_id UUID, p_customer_id UUID, p_phone TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    o public.orders%ROWTYPE;
    v_phone TEXT := pg_catalog.btrim(p_phone);
    v_action TEXT;
BEGIN
    IF p_customer_id IS NULL OR v_phone IS NULL OR v_phone !~ '^\+?[0-9]{7,15}$' THEN
        RAISE EXCEPTION 'Valid customer and delivery phone required.';
    END IF;
    SELECT * INTO o FROM public.orders WHERE id = p_internal_order_id AND profile_id = p_customer_id
        AND idempotency_key IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Checkout order not found.'; END IF;
    IF o.phone_snapshot IS NOT NULL AND o.phone_snapshot IS DISTINCT FROM v_phone THEN
        RAISE EXCEPTION 'Delivery phone changed; start a new checkout attempt.';
    END IF;
    IF o.status <> 'pending' OR o.payment_status <> 'pending' OR o.checkout_expires_at IS NULL
       OR o.checkout_expires_at <= pg_catalog.clock_timestamp() THEN
        RAISE EXCEPTION 'Checkout is no longer payable.';
    END IF;
    IF o.razorpay_init_status = 'not_started' THEN
        UPDATE public.orders SET phone_snapshot = v_phone, razorpay_receipt = o.id::TEXT,
            razorpay_init_status = 'creating', razorpay_init_started_at = pg_catalog.clock_timestamp()
        WHERE id = o.id RETURNING * INTO o;
        v_action := 'create';
    ELSIF o.razorpay_init_status = 'ready' THEN
        v_action := 'ready';
    ELSE
        v_action := 'recover';
    END IF;
    RETURN pg_catalog.jsonb_build_object('action', v_action, 'order_id', o.id,
        'receipt', o.razorpay_receipt, 'razorpay_order_id', o.razorpay_order_id,
        'amount_paise', (o.total_amount * 100)::BIGINT, 'currency', 'INR', 'expires_at', o.checkout_expires_at);
END;
$$;

-- Mark uncertain API outcome without overwriting a ready association.
CREATE FUNCTION public.mark_razorpay_initialization_unknown(p_internal_order_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    UPDATE public.orders SET razorpay_init_status = 'unknown'
    WHERE id = p_internal_order_id AND razorpay_init_status = 'creating';
END;
$$;

-- Backend supplies provider-verified order fields from API response or lookup.
-- Association may be saved after expiry so that a late capture can be reconciled.
-- A recovered association is never a license to reopen an expired checkout.
CREATE FUNCTION public.bind_razorpay_order(
    p_internal_order_id UUID, p_rzp_order_id TEXT, p_receipt TEXT,
    p_amount_paise BIGINT, p_currency TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE o public.orders%ROWTYPE;
BEGIN
    SELECT * INTO o FROM public.orders WHERE id = p_internal_order_id AND idempotency_key IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Checkout order not found.'; END IF;
    IF p_rzp_order_id IS NULL OR pg_catalog.btrim(p_rzp_order_id) = ''
       OR o.razorpay_receipt IS NULL OR p_receipt IS DISTINCT FROM o.razorpay_receipt
       OR p_amount_paise IS DISTINCT FROM (o.total_amount * 100)::BIGINT
       OR p_currency IS DISTINCT FROM 'INR' OR o.phone_snapshot IS NULL
       OR o.razorpay_init_status NOT IN ('creating', 'unknown', 'ready') THEN
        RAISE EXCEPTION 'Provider order does not match initialized checkout.';
    END IF;
    IF o.razorpay_order_id IS NOT NULL AND o.razorpay_order_id <> p_rzp_order_id THEN
        RAISE EXCEPTION 'Conflicting provider order association; manual reconciliation required.';
    END IF;
    UPDATE public.orders SET razorpay_order_id = p_rzp_order_id, razorpay_init_status = 'ready'
    WHERE id = o.id RETURNING * INTO o;
    RETURN pg_catalog.jsonb_build_object('order_id', o.id, 'razorpay_order_id', o.razorpay_order_id,
        'amount_paise', p_amount_paise, 'currency', p_currency, 'expires_at', o.checkout_expires_at,
        'payable', o.status = 'pending' AND o.payment_status = 'pending'
            AND o.checkout_expires_at > pg_catalog.clock_timestamp());
END;
$$;

-- Claim an authenticated webhook event after raw-body HMAC verification.
-- The server must pass stable, minimized event identifiers, not a raw PII payload.
-- Retry failed and abandoned claims. A busy claim is NOT a completed event.
CREATE FUNCTION public.claim_razorpay_webhook(p_event_id TEXT, p_event_type TEXT, p_payload JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e public.razorpay_webhook_events%ROWTYPE; v_token UUID;
BEGIN
    IF COALESCE(pg_catalog.btrim(p_event_id), '') = '' OR COALESCE(pg_catalog.btrim(p_event_type), '') = ''
       OR pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Invalid webhook event.';
    END IF;
    INSERT INTO public.razorpay_webhook_events(razorpay_event_id, event_type, payload)
    VALUES (p_event_id, p_event_type, p_payload) ON CONFLICT (razorpay_event_id) DO NOTHING;
    SELECT * INTO STRICT e FROM public.razorpay_webhook_events WHERE razorpay_event_id = p_event_id FOR UPDATE;
    IF e.event_type IS DISTINCT FROM p_event_type OR e.payload IS DISTINCT FROM p_payload THEN
        RAISE EXCEPTION 'Webhook event identity conflict.';
    END IF;
    IF e.processed_status IN ('processed', 'ignored') THEN
        RETURN pg_catalog.jsonb_build_object('action', 'completed');
    END IF;
    IF e.processed_status = 'processing' AND e.processing_expires_at > pg_catalog.clock_timestamp() THEN
        RETURN pg_catalog.jsonb_build_object('action', 'busy');
    END IF;
    v_token := pg_catalog.gen_random_uuid();
    UPDATE public.razorpay_webhook_events SET processed_status = 'processing',
        processing_token = v_token, processing_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        attempt_count = attempt_count + 1, error_message = NULL
    WHERE id = e.id;
    RETURN pg_catalog.jsonb_build_object('action', 'process', 'token', v_token);
END;
$$;

-- The lease token prevents a stale worker from overwriting a newer worker's result.
CREATE FUNCTION public.finish_razorpay_webhook(p_event_id TEXT, p_token UUID, p_status TEXT, p_error TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF p_token IS NULL OR p_status IS NULL OR p_status NOT IN ('processed', 'ignored', 'failed') THEN
        RAISE EXCEPTION 'Invalid webhook completion.';
    END IF;
    UPDATE public.razorpay_webhook_events SET processed_status = p_status,
        processing_token = NULL, processing_expires_at = NULL,
        processed_at = CASE WHEN p_status IN ('processed', 'ignored') THEN pg_catalog.clock_timestamp() ELSE NULL END,
        error_message = CASE WHEN p_status = 'failed' THEN pg_catalog.left(p_error, 500) ELSE NULL END
    WHERE razorpay_event_id = p_event_id AND processed_status = 'processing' AND processing_token = p_token;
    RETURN FOUND;
END;
$$;

-- Trusted backend only: caller MUST fetch and verify an actual captured payment
-- from Razorpay (including order, amount, currency and environment). SQL cannot
-- authenticate a provider API response. Never expose this RPC to browser roles.
-- Lock order: order -> payment-ID advisory lock -> all products -> all variants
-- -> all this order's reservations. No other order lock is acquired while holding
-- inventory locks. This is compatible with 0008 and 0010.
CREATE FUNCTION public.finalize_payment(
    p_internal_order_id UUID, p_rzp_order_id TEXT, p_rzp_payment_id TEXT,
    p_amount_paise BIGINT, p_currency TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    o public.orders%ROWTYPE;
    pay public.razorpay_payments%ROWTYPE;
    v public.product_variants%ROWTYPE;
    item RECORD;
    r public.inventory_reservations%ROWTYPE;
    v_id UUID;
    v_now TIMESTAMPTZ;
    v_reason TEXT;
    v_count BIGINT;
    v_other_reserved BIGINT;
    v_new_stock INTEGER;
    v_outcome TEXT;
BEGIN
    IF p_internal_order_id IS NULL OR COALESCE(pg_catalog.btrim(p_rzp_order_id), '') = ''
       OR COALESCE(pg_catalog.btrim(p_rzp_payment_id), '') = ''
       OR p_amount_paise IS NULL OR p_amount_paise <= 0
       OR p_currency IS NULL OR p_currency !~ '^[A-Z]{3}$' THEN
        RAISE EXCEPTION 'Invalid captured payment arguments.';
    END IF;
    SELECT * INTO o FROM public.orders WHERE id = p_internal_order_id FOR UPDATE;
    IF NOT FOUND OR o.idempotency_key IS NULL OR o.checkout_expires_at IS NULL
       OR o.razorpay_order_id IS DISTINCT FROM p_rzp_order_id
       OR o.razorpay_init_status <> 'ready' THEN
        RAISE EXCEPTION 'Checkout or provider order association not found.';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('alex_rzp_payment:' || p_rzp_payment_id, 0));
    SELECT * INTO pay FROM public.razorpay_payments WHERE razorpay_payment_id = p_rzp_payment_id FOR UPDATE;
    IF FOUND THEN
        IF pay.order_id IS DISTINCT FROM o.id OR pay.razorpay_order_id IS DISTINCT FROM p_rzp_order_id
           OR pay.amount_paise IS DISTINCT FROM p_amount_paise OR pay.currency IS DISTINCT FROM p_currency THEN
            RAISE EXCEPTION 'Conflicting payment identity or financial details.';
        END IF;
        IF pay.fulfillment_outcome IS NOT NULL THEN
            RETURN pg_catalog.jsonb_build_object('success', true, 'replayed', true,
                'order_id', o.id, 'fulfilled', pay.fulfillment_outcome = 'fulfilled',
                'reconciliation_required', pay.fulfillment_outcome = 'reconciliation_required',
                'order_reconciliation_status', o.reconciliation_status, 'reason', pay.reconciliation_reason);
        END IF;
    ELSE
        INSERT INTO public.razorpay_payments(order_id, razorpay_payment_id, razorpay_order_id, amount_paise, currency, status, verified_at)
        VALUES (o.id, p_rzp_payment_id, p_rzp_order_id, p_amount_paise, p_currency, 'captured', pg_catalog.clock_timestamp())
        RETURNING * INTO pay;
    END IF;

    -- Persist independently verified captured financial discrepancies rather than
    -- pretending they did not happen. No inventory mutation on these branches.
    IF o.payment_status = 'captured' OR o.successful_payment_id IS NOT NULL OR o.status = 'confirmed' THEN
        v_reason := 'additional_captured_payment';
    ELSIF p_currency <> 'INR' OR p_amount_paise <> (o.total_amount * 100)::BIGINT THEN
        v_reason := 'amount_or_currency_mismatch';
    ELSIF o.status <> 'pending' THEN
        v_reason := 'order_not_pending';
    END IF;

    IF v_reason IS NULL THEN
        SELECT COUNT(*) INTO v_count FROM public.order_items WHERE order_id = o.id;
        IF v_count = 0 OR EXISTS (SELECT 1 FROM public.order_items WHERE order_id = o.id
            AND (variant_id IS NULL OR product_id IS NULL OR quantity <= 0))
           OR EXISTS (SELECT 1 FROM public.order_items WHERE order_id = o.id GROUP BY variant_id HAVING COUNT(*) <> 1)
           OR v_count <> (SELECT COUNT(*) FROM public.inventory_reservations WHERE order_id = o.id) THEN
            v_reason := 'invalid_order_item_or_reservation_count';
        END IF;
    END IF;

    IF v_reason IS NULL THEN
        FOR v_id IN SELECT DISTINCT product_id FROM public.order_items WHERE order_id = o.id ORDER BY 1 LOOP
            PERFORM 1 FROM public.products WHERE id = v_id AND is_active IS TRUE FOR UPDATE;
            IF NOT FOUND THEN v_reason := 'product_unavailable'; END IF;
        END LOOP;
        -- Lock ALL variants before inspecting any reservation expiry.
        FOR item IN SELECT variant_id, product_id FROM public.order_items WHERE order_id = o.id ORDER BY variant_id LOOP
            PERFORM 1 FROM public.product_variants WHERE id = item.variant_id AND product_id = item.product_id
                AND is_active IS TRUE FOR UPDATE;
            IF NOT FOUND THEN v_reason := 'variant_unavailable_or_wrong_parent'; END IF;
        END LOOP;
        PERFORM 1 FROM public.inventory_reservations WHERE order_id = o.id ORDER BY variant_id FOR UPDATE;
        v_now := pg_catalog.clock_timestamp();
        IF o.checkout_expires_at <= v_now THEN v_reason := 'checkout_expired'; END IF;
        IF v_reason IS NULL THEN
            FOR item IN SELECT * FROM public.order_items WHERE order_id = o.id ORDER BY variant_id LOOP
                SELECT * INTO STRICT v FROM public.product_variants WHERE id = item.variant_id AND product_id = item.product_id;
                SELECT * INTO r FROM public.inventory_reservations WHERE order_id = o.id AND variant_id = item.variant_id;
                IF NOT FOUND OR r.quantity IS DISTINCT FROM item.quantity OR r.status <> 'active' OR r.expires_at <= v_now THEN
                    v_reason := 'missing_mismatched_or_expired_reservation'; EXIT;
                END IF;
                IF v.attributes IS DISTINCT FROM item.variant_attributes_snapshot OR v.sku IS DISTINCT FROM item.variant_sku_snapshot THEN
                    v_reason := 'variant_identity_changed'; EXIT;
                END IF;
                SELECT COALESCE(SUM(quantity), 0) INTO v_other_reserved FROM public.inventory_reservations
                WHERE variant_id = item.variant_id AND order_id <> o.id AND status = 'active' AND expires_at > v_now;
                IF v.stock_quantity::BIGINT - item.quantity < v_other_reserved THEN
                    v_reason := 'insufficient_unreserved_physical_stock'; EXIT;
                END IF;
            END LOOP;
        END IF;
    END IF;

    IF v_reason IS NOT NULL THEN
        -- Preserve confirmed fulfillment or previous terminal status. Only a pending
        -- order becomes payment_review, so 0010 expiry/release cannot treat it as unpaid.
        UPDATE public.inventory_reservations SET status = CASE WHEN expires_at <= pg_catalog.clock_timestamp()
            THEN 'expired' ELSE 'released' END WHERE order_id = o.id AND status = 'active';
        UPDATE public.orders SET status = CASE WHEN status = 'pending' THEN 'payment_review' ELSE status END,
            payment_status = 'captured', reconciliation_status = 'required' WHERE id = o.id;
        v_outcome := 'reconciliation_required';
    ELSE
        FOR item IN SELECT * FROM public.order_items WHERE order_id = o.id ORDER BY variant_id LOOP
            SELECT * INTO STRICT v FROM public.product_variants WHERE id = item.variant_id;
            v_new_stock := v.stock_quantity - item.quantity;
            UPDATE public.product_variants SET stock_quantity = v_new_stock, updated_at = pg_catalog.clock_timestamp() WHERE id = v.id;
            IF v.is_default THEN
                UPDATE public.products SET stock_quantity = v_new_stock, updated_at = pg_catalog.clock_timestamp() WHERE id = v.product_id;
            END IF;
            INSERT INTO public.inventory_movements(variant_id, movement_type, quantity, quantity_before, quantity_after,
                reference_type, reference_id, notes, created_by)
            VALUES (v.id, 'reservation_consumed', -item.quantity, v.stock_quantity, v_new_stock,
                'order', o.id, 'Verified captured payment', NULL);
            UPDATE public.inventory_reservations SET status = 'consumed' WHERE order_id = o.id AND variant_id = v.id;
        END LOOP;
        UPDATE public.orders SET status = 'confirmed', payment_status = 'captured',
            reconciliation_status = 'none', successful_payment_id = p_rzp_payment_id WHERE id = o.id;
        v_outcome := 'fulfilled';
    END IF;
    UPDATE public.razorpay_payments SET status = 'captured', verified_at = pg_catalog.clock_timestamp(),
        fulfillment_outcome = v_outcome, reconciliation_reason = v_reason WHERE id = pay.id;
    RETURN pg_catalog.jsonb_build_object('success', true, 'replayed', false, 'order_id', o.id,
        'fulfilled', v_outcome = 'fulfilled', 'reconciliation_required', v_outcome = 'reconciliation_required',
        'order_reconciliation_status', CASE WHEN v_reason IS NULL THEN 'none' ELSE 'required' END, 'reason', v_reason);
END;
$$;

-- All newly created RPCs are explicitly backend-only. The 0010 lifecycle RPCs
-- already serialize on the order and act only on pending orders; payment_review
-- and confirmed are not eligible. No changes to deployed migration files.
DO $$
DECLARE f TEXT;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'public.claim_razorpay_order_initialization(uuid,uuid,text)',
        'public.mark_razorpay_initialization_unknown(uuid)',
        'public.bind_razorpay_order(uuid,text,text,bigint,text)',
        'public.claim_razorpay_webhook(text,text,jsonb)',
        'public.finish_razorpay_webhook(text,uuid,text,text)',
        'public.finalize_payment(uuid,text,text,bigint,text)',
        'public.prevent_payment_regression()'
    ] LOOP
        EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC, anon, authenticated';
        EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO service_role';
        IF pg_catalog.has_function_privilege('anon', f, 'EXECUTE') OR
           pg_catalog.has_function_privilege('authenticated', f, 'EXECUTE') OR
           NOT pg_catalog.has_function_privilege('service_role', f, 'EXECUTE') THEN
            RAISE EXCEPTION 'Unexpected payment function permissions: %', f;
        END IF;
    END LOOP;
END;
$$;

-- No automatic refund, live-mode enablement, scheduler or payment calls in SQL.
-- Backend must recover uncertain provider orders by receipt and validate exact
-- association. Webhook busy/failure responses must be retryable until durable
-- processing succeeds; scheduled recovery/manual review is still required.
COMMIT;
