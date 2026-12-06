import { requireAdminUser } from '@/lib/admin';
import { createClient } from '@/utils/supabase/server';
import ProductsClient, { Product } from './ProductsClient';
import { connection } from 'next/server';

import { createClient as createSupabaseClient } from '@supabase/supabase-js';

export const metadata = {
  title: 'Manage Products | Admin',
};

export default async function AdminProductsPage() {
  await requireAdminUser();
  await connection();
  const supabase = await createClient();

    const { data: productsData, error: productsError } = await supabase
    .from('products')
    .select(`
      id,
      name,
      slug,
      sku,
      product_type,
      description,
      is_active,
      category_id,
      categories (
        id,
        title
      ),
      product_images (
        url,
        display_order
      ),
      product_variants (
        id,
        sku,
        price,
        compare_at_price,
        stock_quantity,
        is_default,
        is_active,
        attributes
      )
    `)
    .order('created_at', { ascending: false });

  // Fetch categories for the form
  const { data: categoriesData, error: categoriesError } = await supabase
    .from('categories')
    .select('id, title')
    .order('title', { ascending: true });

  const products = (productsData || []).map((p: Record<string, unknown>) => {
    const rawVariants = (p.product_variants as Record<string, unknown>[]) || [];
    const defaultVariant = rawVariants.find(v => Boolean(v.is_default)) || rawVariants.sort((a, b) => String(a.id).localeCompare(String(b.id)))[0];
    const rawImages = (p.product_images as Record<string, unknown>[]) || [];
    const featuredImage = rawImages.sort((a, b) => Number(a.display_order) - Number(b.display_order))[0]?.url as string || null;

    return {
      id: String(p.id),
      product_type: String(p.product_type || 'simple'),
      name: String(p.name),
      slug: String(p.slug),
      sku: String(p.sku),
      description: p.description ? String(p.description) : null,
      is_active: Boolean(p.is_active),
      category_id: p.category_id ? String(p.category_id) : null,
      categories: Array.isArray(p.categories) ? p.categories[0] : (p.categories || null),
      featuredImage,

      // Default Variant Mapping
      variantId: defaultVariant ? String(defaultVariant.id) : '',
      price: defaultVariant ? Number(defaultVariant.price) : 0,
      compare_at_price: defaultVariant && defaultVariant.compare_at_price !== null && defaultVariant.compare_at_price !== undefined ? Number(defaultVariant.compare_at_price) : null,
      stock_quantity: defaultVariant ? Number(defaultVariant.stock_quantity) : 0,

      variants: rawVariants.map(v => ({
        id: String(v.id),
        sku: String(v.sku),
        price: Number(v.price),
        compare_at_price: v.compare_at_price !== null && v.compare_at_price !== undefined ? Number(v.compare_at_price) : null,
        stock_quantity: Number(v.stock_quantity),
        is_default: Boolean(v.is_default),
        is_active: Boolean(v.is_active),
        attributes: (v.attributes as Record<string, string>) || {}
      }))
    };
  }) as Product[];

  const adminSupabase = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

  const allImagePaths = Array.from(new Set(products.map(p => p.featuredImage).filter(Boolean))) as string[];
  const signedUrlsMap: Record<string, string> = {};

  if (allImagePaths.length > 0) {
    const { data: signedData } = await adminSupabase.storage.from('product-images').createSignedUrls(allImagePaths, 3600);
    if (signedData) {
      signedData.forEach(res => {
        if (res.signedUrl && res.path) signedUrlsMap[res.path] = res.signedUrl;
      });
    }
  }

  products.forEach(p => {
    if (p.featuredImage && signedUrlsMap[p.featuredImage]) {
      p.featuredImage = signedUrlsMap[p.featuredImage];
    } else {
      p.featuredImage = null; // fallback
    }
  });

  const categories = categoriesData || [];

  return (
    <div>
      <ProductsClient
        initialProducts={products}
        categories={categories}
        error={productsError?.message || categoriesError?.message}
      />
    </div>
  );
}

export const instant = false;
