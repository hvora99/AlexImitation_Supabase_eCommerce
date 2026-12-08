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
      is_active,
      image_path,
      products (id)
    `)
    .order('title', { ascending: true });

  const categories = (categoriesData || []) as Category[];

  const allImagePaths = Array.from(new Set(categories.map(c => c.image_path).filter(Boolean))) as string[];
  const signedUrlsMap: Record<string, string> = {};

  if (allImagePaths.length > 0) {
    const { data: signedData } = await supabase.storage.from('category-images').createSignedUrls(allImagePaths, 3600);
    if (signedData) {
      signedData.forEach(res => {
        if (res.signedUrl && res.path) signedUrlsMap[res.path] = res.signedUrl;
      });
    }
  }

  categories.forEach(c => {
    if (c.image_path && signedUrlsMap[c.image_path]) {
      c.image_url = signedUrlsMap[c.image_path];
    } else {
      c.image_url = null;
    }
  });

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
