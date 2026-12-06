-- Migration: 0016_category_image_management.sql
-- Description: Adds image_path to categories and establishes storage policies for category-images bucket.

ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS image_path TEXT;

-- Create the bucket if it doesn't exist (this requires the storage extension, which Supabase has)
INSERT INTO storage.buckets (id, name, public)
VALUES ('category-images', 'category-images', false)
ON CONFLICT (id) DO NOTHING;

-- 1. Restrict INSERT (Upload) to Administrators only
DROP POLICY IF EXISTS "Admins can insert category images" ON storage.objects;
CREATE POLICY "Admins can insert category images"
ON storage.objects
FOR INSERT
TO authenticated, service_role
WITH CHECK (
    bucket_id = 'category-images'
    AND public.is_admin(auth.uid())
);

-- 2. Restrict UPDATE (Replace) to Administrators only
DROP POLICY IF EXISTS "Admins can update category images" ON storage.objects;
CREATE POLICY "Admins can update category images"
ON storage.objects
FOR UPDATE
TO authenticated, service_role
USING (
    bucket_id = 'category-images'
    AND public.is_admin(auth.uid())
)
WITH CHECK (
    bucket_id = 'category-images'
    AND public.is_admin(auth.uid())
);

-- 3. Restrict DELETE to Administrators only
DROP POLICY IF EXISTS "Admins can delete category images" ON storage.objects;
CREATE POLICY "Admins can delete category images"
ON storage.objects
FOR DELETE
TO authenticated, service_role
USING (
    bucket_id = 'category-images'
    AND public.is_admin(auth.uid())
);

-- 4. Restrict SELECT to Administrators only
DROP POLICY IF EXISTS "Admins can view category images" ON storage.objects;
CREATE POLICY "Admins can view category images"
ON storage.objects
FOR SELECT
TO authenticated, service_role
USING (
    bucket_id = 'category-images'
    AND public.is_admin(auth.uid())
);
