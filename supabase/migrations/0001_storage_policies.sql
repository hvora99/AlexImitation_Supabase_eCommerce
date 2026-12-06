-- Migration: 0001_storage_policies.sql
-- Description: Establishes secure Row Level Security policies for the private 'product-images' storage bucket.
-- Assumptions: The bucket 'product-images' has already been created in the Supabase Dashboard and is set to Private.

-- =====================================================================================
-- IMPORTANT SECURITY NOTICE REGARDING POSTGRESQL POLICIES
-- PostgreSQL permissive policies (the default) are evaluated using a boolean 'OR'.
-- This means if ANY policy grants access, access is allowed.
--
-- The policies below grant strict admin-only access to 'product-images'. However,
-- if your remote Supabase instance has preexisting permissive policies on `storage.objects`
-- (e.g., a blanket "Public Access to All Buckets" policy), those remote policies will
-- bypass these restrictions.
--
-- Ensure no other unintended permissive policies exist for the 'product-images' bucket
-- in your live database.
-- =====================================================================================

-- Note: In Supabase, the storage schema is automatically managed, but we apply policies to the `storage.objects` table.

-- 1. Restrict INSERT (Upload) to Administrators only
DROP POLICY IF EXISTS "Admins can insert product images" ON storage.objects;
CREATE POLICY "Admins can insert product images"
ON storage.objects
FOR INSERT
TO authenticated, service_role
WITH CHECK (
    bucket_id = 'product-images'
    AND public.is_admin(auth.uid())
);

-- 2. Restrict UPDATE (Replace) to Administrators only
DROP POLICY IF EXISTS "Admins can update product images" ON storage.objects;
CREATE POLICY "Admins can update product images"
ON storage.objects
FOR UPDATE
TO authenticated, service_role
USING (
    bucket_id = 'product-images'
    AND public.is_admin(auth.uid())
)
WITH CHECK (
    bucket_id = 'product-images'
    AND public.is_admin(auth.uid())
);

-- 3. Restrict DELETE to Administrators only
DROP POLICY IF EXISTS "Admins can delete product images" ON storage.objects;
CREATE POLICY "Admins can delete product images"
ON storage.objects
FOR DELETE
TO authenticated, service_role
USING (
    bucket_id = 'product-images'
    AND public.is_admin(auth.uid())
);

-- 4. Restrict SELECT to Administrators only
-- (Since the bucket is private and we will use the Service Role to generate Signed URLs for public clients,
-- we do not need to grant public SELECT access. Admins can view objects directly via the dashboard or admin tools.)
DROP POLICY IF EXISTS "Admins can view product images" ON storage.objects;
CREATE POLICY "Admins can view product images"
ON storage.objects
FOR SELECT
TO authenticated, service_role
USING (
    bucket_id = 'product-images'
    AND public.is_admin(auth.uid())
);
