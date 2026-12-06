-- Migration: 0002_harden_is_admin.sql
-- Description: Hardens the public.is_admin() function using least-privilege security practices.

-- 1. Redefine the function with an empty search_path and fully qualified table references.
-- This prevents search_path hijacking vulnerabilities.
CREATE OR REPLACE FUNCTION public.is_admin(user_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (SELECT 1 FROM public.admin_users WHERE id = user_id);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- 2. Revoke default public execution privileges.
-- By default, functions in the public schema can be executed by the PUBLIC role.
REVOKE EXECUTE ON FUNCTION public.is_admin(UUID) FROM PUBLIC;

-- 3. Explicitly grant execution privileges to the Supabase API roles that need it.
-- - 'authenticated': Needs to evaluate policies during operations (e.g., to determine if they are an admin interacting with orders, products, etc.).
-- - 'service_role': Needs to evaluate policies for backend trusted operations.
--
-- NOTE: We intentionally DO NOT grant EXECUTE to 'anon'.
-- Why? PostgreSQL evaluates all permissive policies applicable to a role using a boolean OR.
-- It does not guarantee short-circuit evaluation. If an admin policy defaults to PUBLIC,
-- the query planner might attempt to evaluate `is_admin(auth.uid())` for the 'anon' role
-- during a public catalogue read. Since 'anon' lacks EXECUTE permission, the query would crash.
--
-- Granting EXECUTE to 'anon' would fix the crash but introduce an information disclosure risk,
-- allowing unauthenticated users to arbitrarily query the `is_admin(UUID)` function via the REST API.
--
-- The correct solution is role scoping. By altering the administrator policies explicitly
-- TO authenticated (and service_role), we ensure the 'anon' role never matches the administrator
-- policies at all. This completely avoids the function call during public reads while securely
-- locking down the REST API.
GRANT EXECUTE ON FUNCTION public.is_admin(UUID) TO authenticated, service_role;

-- ============================================================================
-- 4. Re-scope Existing Administrator RLS Policies to 'authenticated'
-- ============================================================================
-- We explicitly alter the existing administrator policies (created in 0000_initial_schema.sql)
-- so they only apply TO authenticated (and service_role).
-- This ensures 'anon' can seamlessly evaluate the "Public can view active products"
-- policies without matching the admin policies and crashing due to missing EXECUTE grants.

ALTER POLICY "Admins can manage categories" ON categories TO authenticated, service_role;
ALTER POLICY "Admins can manage products" ON products TO authenticated, service_role;
ALTER POLICY "Admins can manage product images" ON product_images TO authenticated, service_role;
ALTER POLICY "Admins can view profiles" ON profiles TO authenticated, service_role;
ALTER POLICY "Admins can view addresses" ON addresses TO authenticated, service_role;
ALTER POLICY "Admins can manage orders" ON orders TO authenticated, service_role;
ALTER POLICY "Admins can manage order items" ON order_items TO authenticated, service_role;
ALTER POLICY "Admins can manage payments" ON payments TO authenticated, service_role;


