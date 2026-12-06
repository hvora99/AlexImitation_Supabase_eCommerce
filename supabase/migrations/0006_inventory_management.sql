BEGIN;

-- ============================================================
-- 1. PRE-FLIGHT CHECKS
-- ============================================================
DO $$
DECLARE
    v_invalid_count INTEGER;
BEGIN
    IF to_regprocedure('public.is_admin(uuid)') IS NULL THEN
        RAISE EXCEPTION 'Pre-flight check failed: Required function public.is_admin(uuid) is missing.';
    END IF;

    IF to_regprocedure('public.update_updated_at_column()') IS NULL THEN
        RAISE EXCEPTION 'Pre-flight check failed: Required function public.update_updated_at_column() is missing.';
    END IF;

    -- Verify exact data types on product_variants
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='product_variants' AND column_name='id' AND data_type='uuid') THEN
        RAISE EXCEPTION 'Pre-flight check failed: Table public.product_variants.id (uuid) is missing or incompatible.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='product_variants' AND column_name='product_id' AND data_type='uuid') THEN
        RAISE EXCEPTION 'Pre-flight check failed: Table public.product_variants.product_id (uuid) is missing or incompatible.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='product_variants' AND column_name='stock_quantity' AND data_type='integer') THEN
        RAISE EXCEPTION 'Pre-flight check failed: Table public.product_variants.stock_quantity (integer) is missing or incompatible.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='product_variants' AND column_name='is_default' AND data_type='boolean') THEN
        RAISE EXCEPTION 'Pre-flight check failed: Table public.product_variants.is_default (boolean) is missing or incompatible.';
    END IF;

    -- Verify exact data type on orders
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='orders' AND column_name='id' AND data_type='uuid') THEN
        RAISE EXCEPTION 'Pre-flight check failed: Table public.orders.id (uuid) is missing or incompatible.';
    END IF;

    -- Validate no negative or null stock exists
    IF EXISTS (SELECT 1 FROM public.product_variants WHERE stock_quantity < 0 OR stock_quantity IS NULL) THEN
        RAISE EXCEPTION 'Pre-flight check failed: One or more variants contain negative or NULL stock quantities.';
    END IF;

    -- Ensure all existing products have exactly one default variant
    SELECT COUNT(*) INTO v_invalid_count
    FROM public.products p
    LEFT JOIN public.product_variants v ON p.id = v.product_id AND v.is_default = true
    GROUP BY p.id
    HAVING COUNT(v.id) <> 1
    LIMIT 1;

    IF FOUND THEN
        RAISE EXCEPTION 'Pre-flight check failed: All existing products must have exactly one default variant.';
    END IF;
END
$$;

-- ============================================================
-- 2. CREATE INVENTORY MOVEMENTS TABLE
-- ============================================================
CREATE TABLE public.inventory_movements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    variant_id UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    movement_type TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    quantity_before INTEGER NOT NULL CHECK (quantity_before >= 0),
    quantity_after INTEGER NOT NULL CHECK (quantity_after >= 0),
    reference_type TEXT,
    reference_id UUID,
    notes TEXT,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT check_movement_type CHECK (
        movement_type IN (
            'opening_stock',
            'purchase',
            'sale',
            'adjustment_in',
            'adjustment_out',
            'return',
            'cancellation_restore',
            'reservation_consumed'
        )
    ),
    CONSTRAINT check_quantity_sign CHECK (
        (movement_type = 'opening_stock' AND quantity >= 0) OR
        (movement_type IN ('purchase', 'adjustment_in', 'return', 'cancellation_restore') AND quantity > 0) OR
        (movement_type IN ('sale', 'adjustment_out', 'reservation_consumed') AND quantity < 0)
    ),
    CONSTRAINT check_quantity_math CHECK (quantity_after = quantity_before + quantity)
);

CREATE INDEX idx_inventory_movements_variant_id ON public.inventory_movements(variant_id);
CREATE INDEX idx_inventory_movements_reference_id ON public.inventory_movements(reference_id);
CREATE INDEX idx_inventory_movements_created_at ON public.inventory_movements(created_at);
CREATE UNIQUE INDEX idx_inventory_movements_opening_stock ON public.inventory_movements(variant_id) WHERE movement_type = 'opening_stock';

-- ============================================================
-- 3. CREATE INVENTORY RESERVATIONS TABLE
-- ============================================================
CREATE TABLE public.inventory_reservations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
    variant_id UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    status TEXT NOT NULL DEFAULT 'active',
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT check_reservation_status CHECK (
        status IN ('active', 'consumed', 'released', 'expired')
    ),
    CONSTRAINT unique_order_variant_reservation UNIQUE (order_id, variant_id)
);

CREATE INDEX idx_inventory_reservations_order_id ON public.inventory_reservations(order_id);
CREATE INDEX idx_inventory_reservations_variant_id ON public.inventory_reservations(variant_id);
CREATE INDEX idx_inventory_reservations_status_expires ON public.inventory_reservations(status, expires_at);

CREATE TRIGGER update_inventory_reservations_updated_at
BEFORE UPDATE ON public.inventory_reservations
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============================================================
-- 4. INITIALIZE STOCK LEDGER (OPENING STOCK)
-- ============================================================
INSERT INTO public.inventory_movements (
    variant_id,
    movement_type,
    quantity,
    quantity_before,
    quantity_after,
    notes
)
SELECT
    v.id,
    'opening_stock',
    v.stock_quantity,
    0,
    v.stock_quantity,
    'Initial stock ledger initialization (Migration 0006)'
FROM public.product_variants v
WHERE NOT EXISTS (
    SELECT 1 FROM public.inventory_movements m
    WHERE m.variant_id = v.id AND m.movement_type = 'opening_stock'
);

-- ============================================================
-- 5. CREATE ADMIN STOCK ADJUSTMENT RPC
-- ============================================================
CREATE OR REPLACE FUNCTION public.adjust_admin_stock(
    variant_id UUID,
    quantity_change INTEGER,
    reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_current_stock INTEGER;
    v_new_stock INTEGER;
    v_is_active BOOLEAN;
    v_movement_type TEXT;
    v_movement_id UUID;
BEGIN
    -- 1. Identity & Permissions
    IF v_user_id IS NULL OR public.is_admin(v_user_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can adjust stock manually.';
    END IF;

    -- 2. Input Validation
    IF adjust_admin_stock.variant_id IS NULL THEN
        RAISE EXCEPTION 'Invalid adjustment: Variant ID is required.';
    END IF;

    IF adjust_admin_stock.quantity_change IS NULL
       OR adjust_admin_stock.quantity_change = 0 THEN
        RAISE EXCEPTION 'Invalid adjustment: Quantity change must be non-zero.';
    END IF;

    IF trim(COALESCE(adjust_admin_stock.reason, '')) = '' THEN
        RAISE EXCEPTION 'Invalid adjustment: A reason must be provided.';
    END IF;

    -- 3. Lock Variant Row
    SELECT stock_quantity, is_active
    INTO v_current_stock, v_is_active
    FROM public.product_variants
    WHERE id = adjust_admin_stock.variant_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Variant not found: %', adjust_admin_stock.variant_id;
    END IF;

    IF NOT v_is_active THEN
        RAISE EXCEPTION 'Cannot adjust stock for an inactive variant.';
    END IF;

    -- 4. Calculate New Stock
    v_new_stock := v_current_stock + adjust_admin_stock.quantity_change;

    IF v_new_stock < 0 THEN
        RAISE EXCEPTION 'Invalid adjustment: Resulting stock cannot be negative. Current: %, Change: %', v_current_stock, adjust_admin_stock.quantity_change;
    END IF;

    -- 5. Determine Movement Type
    IF adjust_admin_stock.quantity_change > 0 THEN
        v_movement_type := 'adjustment_in';
    ELSE
        v_movement_type := 'adjustment_out';
    END IF;

    -- 6. Update Stock Atomically
    UPDATE public.product_variants
    SET stock_quantity = v_new_stock
    WHERE id = adjust_admin_stock.variant_id;

    -- 7. Insert Ledger Entry
    INSERT INTO public.inventory_movements (
        variant_id,
        movement_type,
        quantity,
        quantity_before,
        quantity_after,
        reference_type,
        notes,
        created_by
    ) VALUES (
        adjust_admin_stock.variant_id,
        v_movement_type,
        adjust_admin_stock.quantity_change,
        v_current_stock,
        v_new_stock,
        'manual_adjustment',
        adjust_admin_stock.reason,
        v_user_id
    ) RETURNING id INTO v_movement_id;

    -- 8. Return Success JSONB
    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'variant_id', adjust_admin_stock.variant_id,
        'movement_id', v_movement_id,
        'quantity_before', v_current_stock,
        'quantity_after', v_new_stock,
        'quantity_change', adjust_admin_stock.quantity_change
    );
END;
$$;

-- Secure the RPC execution
REVOKE ALL ON FUNCTION public.adjust_admin_stock(UUID, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_admin_stock(UUID, INTEGER, TEXT) TO authenticated;

-- ============================================================
-- 6. SECURITY & ROW LEVEL SECURITY (RLS)
-- ============================================================
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_reservations ENABLE ROW LEVEL SECURITY;

-- Revoke default privileges
REVOKE ALL ON TABLE public.inventory_movements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.inventory_reservations FROM PUBLIC, anon, authenticated;

-- Grant minimal required access to authenticated users and service_role
GRANT SELECT ON TABLE public.inventory_movements TO authenticated, service_role;
GRANT SELECT ON TABLE public.inventory_reservations TO authenticated, service_role;

GRANT ALL ON TABLE public.inventory_movements TO service_role;
GRANT ALL ON TABLE public.inventory_reservations TO service_role;

-- Policies for Admins
CREATE POLICY "Admins can view inventory movements"
    ON public.inventory_movements FOR SELECT
    TO authenticated
    USING (public.is_admin(auth.uid()));

CREATE POLICY "Admins can view inventory reservations"
    ON public.inventory_reservations FOR SELECT
    TO authenticated
    USING (public.is_admin(auth.uid()));

COMMIT;
