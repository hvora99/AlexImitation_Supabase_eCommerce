'use server';

import { createClient } from '@/utils/supabase/server';
import { requireAdminUser } from '@/lib/admin';
import { revalidatePath } from 'next/cache';

import { generateSlug } from '@/utils/slug';

export async function deleteCategory(id: string) {
  try {
    await requireAdminUser();
    const supabase = await createClient();

    // Verify it doesn't have any products server-side
    const { count, error: countError } = await supabase
      .from('products')
      .select('*', { count: 'exact', head: true })
      .eq('category_id', id);

    if (countError) return { error: 'Failed to verify associated products.' };
    if (count && count > 0) return { error: `Cannot delete category. It contains ${count} product(s).` };

    // Delete the record and return the deleted data
    const { data: deletedCategory, error: deleteError } = await supabase
      .from('categories')
      .delete()
      .eq('id', id)
      .select('id, image_path')
      .single();

    if (deleteError) {
      if (deleteError.code === '23503') return { error: 'Database restriction: Cannot delete category containing products.' };
      return { error: deleteError.message };
    }

    if (!deletedCategory || !deletedCategory.id) {
      return { error: 'Category not found or already deleted.' };
    }

    // Safely delete image if db delete succeeds and it had an image
    if (deletedCategory.image_path) {
      const { error: imgError } = await supabase.storage.from('category-images').remove([deletedCategory.image_path]);
      if (imgError) {
        console.error(`Failed to remove category image from storage (path: ${deletedCategory.image_path}):`, imgError);
      }
    }

    revalidatePath('/admin/categories');
    revalidatePath('/admin/products');
    revalidatePath('/', 'layout');
    return { success: true };
  } catch (e: unknown) {
    console.error('Error deleting category:', e);
    return { error: 'An unexpected error occurred while deleting.' };
  }
}

export async function saveCategory(formData: FormData) {
  try {
    await requireAdminUser(); // Verifies auth & admin status securely
    const supabase = await createClient();

    const id = formData.get('id') as string;
    const title = formData.get('title') as string;
    const description = formData.get('description') as string;
    const icon = formData.get('icon') as string;
    const isActive = formData.get('isActive') === 'on';
    const imageFile = formData.get('imageFile') as File | null;
    const removeImage = formData.get('removeImage') === 'true';

    if (!title) {
      return { error: 'Title is required.' };
    }

    if (imageFile) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(imageFile.type)) {
        return { error: 'Invalid image format. Only JPEG, PNG, and WebP are supported.' };
      }
      if (imageFile.size > 5 * 1024 * 1024) {
        return { error: 'Image size must be less than 5MB.' };
      }
    }

    let categoryId = id;
    let oldImagePath: string | null = null;

    if (id) {
      const { data: existing } = await supabase.from('categories').select('image_path').eq('id', id).single();
      if (existing) oldImagePath = existing.image_path;
    }

    const categoryData: Record<string, string | boolean | null> = {
      title,
      description: description || null,
      icon: icon || null,
      is_active: isActive,
    };

    if (removeImage) {
      categoryData.image_path = null;
    }

    if (id) {
      const { error } = await supabase.from('categories').update(categoryData).eq('id', id);
      if (error) {
        return { error: error.message };
      }
    } else {
      let baseSlug = generateSlug(title);
      if (!baseSlug) baseSlug = 'category';
      let currentSlug = baseSlug;
      let suffix = 2;
      let inserted = false;
      const MAX_RETRIES = 10;

      while (!inserted && suffix <= MAX_RETRIES + 1) {
        categoryData.slug = currentSlug;
        const { data, error } = await supabase.from('categories').insert(categoryData).select('id').single();
        if (error) {
          const isSlugConflict = error.code === '23505' && (
            error.message?.includes('categories_slug_key') ||
            ((error as unknown) as { details?: string }).details?.includes('categories_slug_key')
          );
          if (isSlugConflict) {
            currentSlug = `${baseSlug}-${suffix}`;
            suffix++;
          } else {
            return { error: error.message };
          }
        } else {
          categoryId = data.id;
          inserted = true;
        }
      }
      if (!inserted) {
        return { error: 'Could not generate a unique slug after maximum attempts. Please try a different title.' };
      }
    }

    // Handle image upload after we have a categoryId
    if (imageFile) {
      const fileExt = imageFile.name.split('.').pop()?.toLowerCase();
      const safeFilename = imageFile.name.replace(/[^a-zA-Z0-9]/g, '_');
      const newImagePath = `${categoryId}/${Date.now()}_${safeFilename}.${fileExt}`;

      const { data: uploadData, error: uploadError } = await supabase.storage
        .from('category-images')
        .upload(newImagePath, imageFile);

      if (uploadError) {
        return { error: `Failed to upload image: ${uploadError.message}` };
      }

      const { error: updateError } = await supabase.from('categories').update({ image_path: newImagePath }).eq('id', categoryId);

      if (updateError) {
        // Try to clean up uploaded file
        await supabase.storage.from('category-images').remove([newImagePath]);
        return { error: 'Failed to update category with new image.' };
      }

      if (oldImagePath) {
        await supabase.storage.from('category-images').remove([oldImagePath]);
      }
    } else if (removeImage && oldImagePath) {
      await supabase.storage.from('category-images').remove([oldImagePath]);
    }

    revalidatePath('/admin/categories');
    revalidatePath('/admin/products');
    revalidatePath('/', 'layout');
    return { success: true };
  } catch (e: unknown) {
    if (e && typeof e === 'object' && 'digest' in e && typeof e.digest === 'string' && e.digest.startsWith('NEXT_REDIRECT')) {
      throw e;
    }
    console.error('Error saving category:', e);
    return { error: 'An unexpected error occurred while saving.' };
  }
}
