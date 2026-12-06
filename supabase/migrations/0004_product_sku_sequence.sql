
BEGIN;

-- ============================================================
-- 1. PRE-FLIGHT CHECKS
-- ============================================================

DO $$
BEGIN
    IF CURRENT_USER <> 'postgres' THEN
        RAISE EXCEPTION
            'Run this migration as postgres. Current user: %',
            CURRENT_USER;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_roles
        WHERE rolname = 'sku_sequence_owner'
          AND rolcanlogin = false
    ) THEN
        RAISE EXCEPTION
            'Required NOLOGIN role sku_sequence_owner is missing.';
    END IF;

    IF NOT pg_has_role(
        CURRENT_USER,
        'sku_sequence_owner',
        'SET'
    ) THEN
        RAISE EXCEPTION
            'postgres cannot SET ROLE sku_sequence_owner.';
    END IF;

    IF to_regprocedure('public.is_admin(uuid)') IS NULL THEN
        RAISE EXCEPTION
            'Required function public.is_admin(uuid) is missing.';
    END IF;

    IF to_regprocedure('auth.uid()') IS NULL THEN
        RAISE EXCEPTION
            'Required function auth.uid() is missing.';
    END IF;
END
$$;

-- Temporarily grant the owner role the privileges required
-- to create and own the counter table and generator function.

GRANT USAGE, CREATE ON SCHEMA public
TO sku_sequence_owner;

GRANT USAGE ON SCHEMA auth
TO sku_sequence_owner;

GRANT EXECUTE ON FUNCTION public.is_admin(uuid)
TO sku_sequence_owner;

GRANT EXECUTE ON FUNCTION auth.uid()
TO sku_sequence_owner;


-- ============================================================
-- 2. CREATE COUNTER TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.product_sku_counters (
    period TEXT PRIMARY KEY,
    last_value INTEGER NOT NULL DEFAULT 0
        CHECK (last_value >= 0)
);

-- Block direct client access.

ALTER TABLE public.product_sku_counters
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.product_sku_counters
FROM PUBLIC, anon, authenticated, service_role;


-- ============================================================
-- 3. LOCK PRODUCTS DURING VALIDATION AND COUNTER SEEDING
-- ============================================================

LOCK TABLE public.products IN ACCESS EXCLUSIVE MODE;


-- ============================================================
-- 4. VALIDATE EXISTING SKUs
-- ============================================================

DO $$
DECLARE
    invalid_record RECORD;
    duplicate_record RECORD;
BEGIN

    -- Reject malformed ALEX-prefixed SKUs.

    SELECT sku
    INTO invalid_record
    FROM public.products
    WHERE sku LIKE 'ALEX%'
      AND sku !~ '^ALEX[0-9]{2}(0[1-9]|1[0-2])[0-9]{4}$'
    LIMIT 1;

    IF FOUND THEN
        RAISE EXCEPTION
            'Malformed ALEX SKU detected: %',
            invalid_record.sku;
    END IF;

    -- Reject duplicate valid ALEX SKUs.

    SELECT sku, COUNT(*) AS duplicate_count
    INTO duplicate_record
    FROM public.products
    WHERE sku ~ '^ALEX[0-9]{2}(0[1-9]|1[0-2])[0-9]{4}$'
    GROUP BY sku
    HAVING COUNT(*) > 1
    LIMIT 1;

    IF FOUND THEN
        RAISE EXCEPTION
            'Duplicate ALEX SKU detected: %, count: %',
            duplicate_record.sku,
            duplicate_record.duplicate_count;
    END IF;

END
$$;


-- ============================================================
-- 5. SEED MONTHLY COUNTERS FROM EXISTING SKUs
-- ============================================================

INSERT INTO public.product_sku_counters (
    period,
    last_value
)
SELECT
    SUBSTRING(sku FROM '^ALEX([0-9]{4})[0-9]{4}$'),
    MAX(
        SUBSTRING(
            sku FROM '^ALEX[0-9]{4}([0-9]{4})$'
        )::INTEGER
    )
FROM public.products
WHERE sku ~ '^ALEX[0-9]{2}(0[1-9]|1[0-2])[0-9]{4}$'
GROUP BY
    SUBSTRING(sku FROM '^ALEX([0-9]{4})[0-9]{4}$')
ON CONFLICT (period)
DO UPDATE SET
    last_value = GREATEST(
        public.product_sku_counters.last_value,
        EXCLUDED.last_value
    );


-- ============================================================
-- 6. CREATE SECURE SKU GENERATOR
-- ============================================================

CREATE OR REPLACE FUNCTION public.generate_next_sku()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    jwt_role TEXT :=
        pg_catalog.current_setting(
            'request.jwt.claim.role',
            true
        );

    current_period TEXT;
    next_seq_val INTEGER;

BEGIN

    -- Only accept requests coming through Supabase PostgREST.

    IF SESSION_USER = 'authenticator' THEN

        IF jwt_role = 'authenticated' THEN

            -- Authenticated users must be administrators.

            IF NOT public.is_admin(auth.uid()) THEN
                RAISE EXCEPTION
                    'Unauthorized SKU generation: User is not an admin.';
            END IF;

        ELSIF jwt_role = 'service_role' THEN

            -- Trusted backend service role.

            NULL;

        ELSE

            RAISE EXCEPTION
                'Unauthorized SKU generation: Access denied for API role %.',
                COALESCE(jwt_role, 'NULL');

        END IF;

    ELSE

        -- Direct SQL execution is intentionally prohibited.

        RAISE EXCEPTION
            'Unauthorized SKU generation: Direct database execution is prohibited. Caller: %',
            SESSION_USER;

    END IF;


    -- Generate YYMM using India Standard Time.

    current_period :=
        pg_catalog.to_char(
            CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata',
            'YYMM'
        );


    -- Atomically increment the monthly counter.

    INSERT INTO public.product_sku_counters (
        period,
        last_value
    )
    VALUES (
        current_period,
        1
    )
    ON CONFLICT (period)
    DO UPDATE SET
        last_value =
            public.product_sku_counters.last_value + 1
    RETURNING last_value
    INTO next_seq_val;


    -- Never exceed 9999 per month.

    IF next_seq_val > 9999 THEN
        RAISE EXCEPTION
            'SKU capacity exceeded for period %: sequence value % is greater than 9999.',
            current_period,
            next_seq_val;
    END IF;


    RETURN
        'ALEX'
        || current_period
        || pg_catalog.lpad(
            next_seq_val::TEXT,
            4,
            '0'
        );

END;

$function$;


-- ============================================================
-- 7. TRANSFER OWNERSHIP
-- ============================================================

ALTER TABLE public.product_sku_counters
OWNER TO sku_sequence_owner;

ALTER FUNCTION public.generate_next_sku()
OWNER TO sku_sequence_owner;


-- Remove temporary CREATE permission.

REVOKE CREATE ON SCHEMA public
FROM sku_sequence_owner;


-- ============================================================
-- 8. FUNCTION EXECUTION PERMISSIONS
-- ============================================================

REVOKE ALL ON FUNCTION public.generate_next_sku()
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.generate_next_sku()
TO authenticated, service_role;


-- ============================================================
-- 9. CONFIGURE PRODUCTS SKU DEFAULT
-- ============================================================

ALTER TABLE public.products
ALTER COLUMN sku
SET DEFAULT public.generate_next_sku();


-- ============================================================
-- 10. FINAL VALIDATION BEFORE COMMIT
-- ============================================================

DO $$
DECLARE
    counter_owner TEXT;
    function_owner TEXT;
    sku_default TEXT;
BEGIN

    SELECT pg_catalog.pg_get_userbyid(c.relowner)
    INTO counter_owner
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n
      ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'product_sku_counters';

    SELECT pg_catalog.pg_get_userbyid(p.proowner)
    INTO function_owner
    FROM pg_catalog.pg_proc p
    WHERE p.oid =
        'public.generate_next_sku()'::regprocedure;

    SELECT pg_catalog.pg_get_expr(d.adbin, d.adrelid)
    INTO sku_default
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c
      ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n
      ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_attrdef d
      ON d.adrelid = a.attrelid
     AND d.adnum = a.attnum
    WHERE n.nspname = 'public'
      AND c.relname = 'products'
      AND a.attname = 'sku';

    IF counter_owner <> 'sku_sequence_owner' THEN
        RAISE EXCEPTION
            'Counter table ownership validation failed: %',
            counter_owner;
    END IF;

    IF function_owner <> 'sku_sequence_owner' THEN
        RAISE EXCEPTION
            'Generator function ownership validation failed: %',
            function_owner;
    END IF;

    IF sku_default IS NULL
       OR sku_default NOT LIKE '%generate_next_sku%' THEN
        RAISE EXCEPTION
            'Products SKU default validation failed: %',
            sku_default;
    END IF;

    IF NOT has_function_privilege(
        'sku_sequence_owner',
        'public.is_admin(uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION
            'Owner cannot execute public.is_admin(uuid).';
    END IF;

    IF NOT has_function_privilege(
        'sku_sequence_owner',
        'auth.uid()',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION
            'Owner cannot execute auth.uid().';
    END IF;

    IF NOT has_function_privilege(
        'authenticated',
        'public.generate_next_sku()',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION
            'Authenticated execution permission missing.';
    END IF;

    IF NOT has_function_privilege(
        'service_role',
        'public.generate_next_sku()',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION
            'Service role execution permission missing.';
    END IF;

    IF has_function_privilege(
        'anon',
        'public.generate_next_sku()',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION
            'Anonymous users must not execute the SKU generator.';
    END IF;

    IF NOT (
        SELECT relrowsecurity
        FROM pg_catalog.pg_class
        WHERE oid = 'public.product_sku_counters'::regclass
    ) THEN
        RAISE EXCEPTION
            'Counter table RLS is not enabled.';
    END IF;

    RAISE NOTICE
        'SKU migration validation passed. Counter owner: %, Function owner: %, SKU default: %',
        counter_owner,
        function_owner,
        sku_default;

END
$$;


-- ============================================================
-- 11. COMMIT
-- ============================================================

COMMIT;
