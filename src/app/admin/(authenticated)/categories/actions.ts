'use server';

import { createClient } from '@/utils/supabase/server';
import { requireAdminUser } from '@/lib/admin';
import { revalidatePath } from 'next/cache';

export async function saveCategory(formData: FormData) {
  try {
    await requireAdminUser(); // Verifies auth & admin status securely
    const supabase = await createClient();

    const id = formData.get('id') as string;
    const title = formData.get('title') as string;
    const slug = formData.get('slug') as string;
    const description = formData.get('description') as string;
    const icon = formData.get('icon') as string;
    const isActive = formData.get('isActive') === 'on';
    const imageFile = formData.get('imageFile') as File | null;
    const removeImage = formData.get('removeImage') === 'true';

    if (!title || !slug) {
      return { error: 'Title and Slug are required.' };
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
      slug,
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
        if (error.code === '23505') return { error: 'A category with this slug already exists.' };
        return { error: error.message };
      }
    } else {
      const { data, error } = await supabase.from('categories').insert(categoryData).select('id').single();
      if (error) {
        if (error.code === '23505') return { error: 'A category with this slug already exists.' };
        return { error: error.message };
      }
      categoryId = data.id;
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
