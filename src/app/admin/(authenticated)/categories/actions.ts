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

    if (!title || !slug) {
      return { error: 'Title and Slug are required.' };
    }

    const categoryData = {
      title,
      slug,
      description: description || null,
      icon: icon || null,
      is_active: isActive,
    };

    if (id) {
      const { error } = await supabase.from('categories').update(categoryData).eq('id', id);
      if (error) {
        if (error.code === '23505') return { error: 'A category with this slug already exists.' };
        return { error: error.message };
      }
    } else {
      const { error } = await supabase.from('categories').insert(categoryData);
      if (error) {
        if (error.code === '23505') return { error: 'A category with this slug already exists.' };
        return { error: error.message };
      }
    }

    revalidatePath('/admin/categories');
    revalidatePath('/admin/products');
    return { success: true };
  } catch (e: unknown) {
    if (e && typeof e === 'object' && 'digest' in e && typeof e.digest === 'string' && e.digest.startsWith('NEXT_REDIRECT')) {
      throw e;
    }
    console.error('Error saving category:', e);
    return { error: 'An unexpected error occurred while saving.' };
  }
}
