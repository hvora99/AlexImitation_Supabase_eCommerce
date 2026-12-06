BEGIN;

-- Migration: 0016_category_image_management.sql
-- Description: Adds image_path to categories and establishes storage policies for category-images bucket.

ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS image_path TEXT;

-- Create the bucket if it doesn't exist (this requires the storage extension, which Supabase has)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('category-images', 'category-images', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp']::text[])
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']::text[];

-- 1. Restrict INSERT (Upload) to Administrators only
DROP POLICY IF EXISTS "Admins can insert category images" ON storage.objects;
CREATE POLICY "Admins can insert category images"
ON storage.objects
FOR INSERT
TO authenticated, service_role
WITH CHECK (
    bucket_id = 'category-images'
    AND public.is_admin(auth.uid()) IS TRUE
);

-- 2. Restrict UPDATE (Replace) to Administrators only
DROP POLICY IF EXISTS "Admins can update category images" ON storage.objects;
CREATE POLICY "Admins can update category images"
ON storage.objects
FOR UPDATE
TO authenticated, service_role
USING (
    bucket_id = 'category-images'
    AND public.is_admin(auth.uid()) IS TRUE
)
WITH CHECK (
    bucket_id = 'category-images'
    AND public.is_admin(auth.uid()) IS TRUE
);

-- 3. Restrict DELETE to Administrators only
DROP POLICY IF EXISTS "Admins can delete category images" ON storage.objects;
CREATE POLICY "Admins can delete category images"
ON storage.objects
FOR DELETE
TO authenticated, service_role
USING (
    bucket_id = 'category-images'
    AND public.is_admin(auth.uid()) IS TRUE
);

-- 4. Restrict SELECT to Administrators only
DROP POLICY IF EXISTS "Admins can view category images" ON storage.objects;
CREATE POLICY "Admins can view category images"
ON storage.objects
FOR SELECT
TO authenticated, service_role
USING (
    bucket_id = 'category-images'
    AND public.is_admin(auth.uid()) IS TRUE
);

COMMIT;
