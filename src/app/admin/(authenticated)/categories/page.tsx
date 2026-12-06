import { requireAdminUser } from '@/lib/admin';
import { createClient } from '@/utils/supabase/server';
import CategoriesClient, { Category } from './CategoriesClient';
import { connection } from 'next/server';

export const metadata = {
  title: 'Manage Categories | Admin',
};

export default async function AdminCategoriesPage() {
  await requireAdminUser();
  await connection();
  const supabase = await createClient();

  // Fetch all categories (including inactive ones)
  const { data: categoriesData, error: categoriesError } = await supabase
    .from('categories')
    .select(`
      id,
      slug,
      title,
      description,
      icon,
      is_active
    `)
    .order('title', { ascending: true });

  const categories = (categoriesData || []) as Category[];

  return (
    <div>
      <CategoriesClient
        initialCategories={categories}
        error={categoriesError?.message}
      />
    </div>
  );
}

export const instant = false;
