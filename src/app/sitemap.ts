import { MetadataRoute } from 'next';
import { createClient } from '@/utils/supabase/server';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://www.aleximitation.com';
  const supabase = await createClient();

  const { data: products } = await supabase
    .from('products')
    .select('slug, updated_at')
    .eq('is_active', true)
    .is('archived_at', null);

  const { data: categories } = await supabase
    .from('categories')
    .select('slug, updated_at');

  const productUrls = (products || []).map(p => ({
    url: `${baseUrl}/products/${p.slug}`,
    lastModified: new Date(p.updated_at),
    changeFrequency: 'weekly' as const,
    priority: 0.8,
  }));

  const categoryUrls = (categories || []).map(c => ({
    url: `${baseUrl}/categories/${c.slug}`,
    lastModified: new Date(c.updated_at),
    changeFrequency: 'weekly' as const,
    priority: 0.7,
  }));

  const staticPages = [
    '',
    '/products',
    '/categories',
    '/about',
    '/contact',
    '/privacy-policy',
    '/terms',
    '/shipping-policy',
    '/cancellation-policy',
    '/return-policy'
  ].map(route => ({
    url: `${baseUrl}${route}`,
    lastModified: new Date(),
    changeFrequency: 'monthly' as const,
    priority: route === '' ? 1 : 0.6,
  }));

  return [...staticPages, ...categoryUrls, ...productUrls];
}
