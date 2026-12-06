-- Migration: 0003_secure_admin_users.sql
-- Description: Secures the admin_users table and is_admin function by preventing probing and removing client-side read access.

-- 1. Remove the unrestricted PUBLIC SELECT policy on admin_users.
DROP POLICY IF EXISTS "Admins can view admin list" ON public.admin_users;

-- 2. Revoke unnecessary direct table privileges from anon, authenticated, and PUBLIC on public.admin_users.
-- Preserves required owner/service-role administrative provisioning.
REVOKE ALL ON TABLE public.admin_users FROM anon, authenticated, PUBLIC;

-- 3. Prevent authenticated users from probing arbitrary UUIDs through the is_admin(UUID) function.
-- Requires that the supplied UUID matches auth.uid() before checking membership.
CREATE OR REPLACE FUNCTION public.is_admin(user_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
    -- Prevent probing: user_id must match the currently authenticated user's ID
    IF auth.uid() IS NULL OR user_id != auth.uid() THEN
        RETURN FALSE;
    END IF;

    RETURN EXISTS (SELECT 1 FROM public.admin_users WHERE id = user_id);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
