import 'server-only';
import { createClient } from '@/utils/supabase/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { Product, ProductVariant } from '@/types/product';
import { CATEGORIES, Category } from '@/config/categories';
import { connection } from 'next/server';

function getAdminSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url) {
    throw new Error('Environment validation failed: NEXT_PUBLIC_SUPABASE_URL is missing. Please configure it in your environment variables.');
  }

  if (!key) {
    throw new Error('Environment validation failed: SUPABASE_SERVICE_ROLE_KEY is missing. Please configure it in your environment variables.');
  }

  return createSupabaseClient(url, key);
}

function mapProductVariants(rawVariants: Record<string, unknown>[]): ProductVariant[] {
  return rawVariants.map(v => {
    const tiers = (v.product_variant_price_tiers as Record<string, unknown>[]) || [];
    return {
      id: String(v.id),
      productId: String(v.product_id),
      sku: String(v.sku),
      attributes: (v.attributes as Record<string, string>) || {},
      price: Number(v.price),
      compareAtPrice: v.compare_at_price !== null && v.compare_at_price !== undefined ? Number(v.compare_at_price) : undefined,
      mrp: v.mrp !== null && v.mrp !== undefined ? Number(v.mrp) : undefined,
      hsnCode: v.hsn_code ? String(v.hsn_code) : undefined,
      gstRate: v.gst_rate !== null && v.gst_rate !== undefined ? Number(v.gst_rate) : undefined,
      stockQuantity: Number(v.stock_quantity) || 0,
      isDefault: Boolean(v.is_default),
      isActive: Boolean(v.is_active),
      weight_g: v.weight_g != null ? Number(v.weight_g) : undefined,
      length_cm: v.length_cm != null ? Number(v.length_cm) : undefined,
      width_cm: v.width_cm != null ? Number(v.width_cm) : undefined,
      height_cm: v.height_cm != null ? Number(v.height_cm) : undefined,
      is_fragile: Boolean(v.is_fragile),
      moq: v.moq != null ? Number(v.moq) : 1,
      quantity_increment: v.quantity_increment != null ? Number(v.quantity_increment) : 1,
      unit_of_sale: v.unit_of_sale ? String(v.unit_of_sale) : 'piece',
      pieces_per_unit: v.pieces_per_unit != null ? Number(v.pieces_per_unit) : 1,
      price_tiers: tiers.map(t => ({
        minQuantity: Number(t.min_quantity),
        unitPrice: Number(t.unit_price)
      }))
    };
  });
}

/**
 * Fetches active products from Supabase.
 * Maps snake_case database fields to camelCase TypeScript interfaces.
 * Uses the category slug to map the database category back to the static UI category ID.
 */
export async function getActiveProducts(categorySlug?: string): Promise<{ data: Product[], error: string | null }> {
  await connection(); // Opt into dynamic rendering gracefully in Next.js 15+
  try {
    const supabase = await createClient();

    let query = supabase
      .from('products')
      .select(`
        id,
        name,
        slug,
        product_type,
        description,
        is_active,
        brand,
        material,
        country_of_origin,
        manufacturer_info,
        categories!inner(id, slug),
        product_images (url, display_order),
        product_variants (
          id,
          product_id,
          sku,
          attributes,
          price,
          compare_at_price,
            mrp,
            hsn_code,
            gst_rate,
          stock_quantity,
          is_default,
          is_active,
          weight_g,
          length_cm,
          width_cm,
          height_cm,
          is_fragile,
          moq,
          quantity_increment,
          unit_of_sale,
          pieces_per_unit,
          product_variant_price_tiers (
            min_quantity,
            unit_price
          )
        )
      `)
      .eq('is_active', true)
      .order('created_at', { ascending: false });

    if (categorySlug) {
      query = query.eq('categories.slug', categorySlug);
    } else {
      // If no category specified, limit to a reasonable number for homepage
      query = query.limit(50);
    }

    const { data, error } = await query;

    if (error) {
      console.error('Database error fetching products:', error.message);
      return { data: [], error: 'Unable to load products. We are currently experiencing technical difficulties. Please try again later.' };
    }

    if (!data) return { data: [], error: null };

    // Extract all image paths to sign them in bulk
    const allImagePaths = new Set<string>();
    data.forEach((item: Record<string, unknown>) => {
      const images = (item.product_images as Record<string, unknown>[]) || [];
      images.forEach((img: Record<string, unknown>) => {
        if (typeof img.url === 'string') allImagePaths.add(img.url);
      });
    });

    const signedUrlsMap: Record<string, string> = {};
    if (allImagePaths.size > 0) {
      try {
        const adminSupabase = getAdminSupabase();
        const pathsArray = Array.from(allImagePaths);
        const { data: signedData, error: signError } = await adminSupabase
          .storage
          .from('product-images')
          .createSignedUrls(pathsArray, 3600);

        if (!signError && signedData) {
          signedData.forEach((res) => {
            if (res.signedUrl && res.path) {
              signedUrlsMap[res.path] = res.signedUrl;
            }
          });
        }
      } catch (e) {
        console.error('Error generating signed URLs:', e);
      }
    }

    const mappedData = data.map((item: Record<string, unknown>) => {
      // Process Variants
      const rawVariants = (item.product_variants as Record<string, unknown>[]) || [];
      const variants = mapProductVariants(rawVariants);

      const activeVariants = variants.filter(v => v.isActive).sort((a, b) => a.id.localeCompare(b.id));
      const activeDefaultVariant = activeVariants.find(v => v.isDefault) || activeVariants[0];

      if (!activeDefaultVariant) {
        return null; // Handle missing or inactive variants safely by not displaying the product
      }

      // Map the DB category to our static config ID using the slug
      const cat = item.categories as Record<string, string> | undefined;
      const dbCategorySlug = cat?.slug;
      const staticCategory = CATEGORIES.find(c => c.slug === dbCategorySlug);

      // Sort images by display_order
      const rawImages = ((item.product_images as Record<string, unknown>[]) || []).sort(
        (a: Record<string, unknown>, b: Record<string, unknown>) => (Number(a.display_order) || 0) - (Number(b.display_order) || 0)
      );
      const imageUrls = rawImages
        .map((img: Record<string, unknown>) => typeof img.url === 'string' ? signedUrlsMap[img.url] : null)
        .filter(Boolean) as string[];

      return {
        id: String(item.id),
        productType: (item.product_type as 'simple' | 'variable') || 'simple',
        name: String(item.name),
        slug: String(item.slug),
        categoryId: staticCategory ? staticCategory.id : String(cat?.id),
        description: item.description ? String(item.description) : '',
        imageUrls,
        isActive: Boolean(item.is_active),

        // Legacy fields mapping to default active variant
        sku: activeDefaultVariant.sku,
        price: activeDefaultVariant.price,
        compareAtPrice: activeDefaultVariant.compareAtPrice,
        stockQuantity: activeDefaultVariant.stockQuantity,

        // New fields
        defaultVariantId: activeDefaultVariant.id,
        variants,

        brand: item.brand != null ? String(item.brand) : undefined,
        material: item.material != null ? String(item.material) : undefined,
        country_of_origin: item.country_of_origin != null ? String(item.country_of_origin) : undefined,
        manufacturer_info: item.manufacturer_info != null ? String(item.manufacturer_info) : undefined,
      };
    }).filter(Boolean) as Product[];

    return { data: mappedData, error: null };
  } catch (err: unknown) {
    console.error('Unexpected error fetching products.', err);
    return { data: [], error: 'An unexpected error occurred while loading the catalogue. Please try again later.' };
  }
}

export async function getActiveProductBySlug(slug: string): Promise<{ data: Product | null, error: string | null }> {
  await connection();
  try {
    const supabase = await createClient();

    const { data, error } = await supabase
      .from('products')
      .select(`
        id,
        name,
        slug,
        product_type,
        description,
        is_active,
        brand,
        material,
        country_of_origin,
        manufacturer_info,
        categories!inner(id, slug),
        product_images (url, display_order),
        product_variants (
          id,
          product_id,
          sku,
          attributes,
          price,
          compare_at_price,
            mrp,
            hsn_code,
            gst_rate,
          stock_quantity,
          is_default,
          is_active,
          weight_g,
          length_cm,
          width_cm,
          height_cm,
          is_fragile,
          moq,
          quantity_increment,
          unit_of_sale,
          pieces_per_unit,
          product_variant_price_tiers (
            min_quantity,
            unit_price
          )
        )
      `)
      .eq('is_active', true)
      .eq('slug', slug)
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        // No rows returned
        return { data: null, error: null };
      }
      console.error('Database error fetching product:', error.message);
      return { data: null, error: 'Unable to load product. Please try again later.' };
    }

    if (!data) return { data: null, error: null };

    const item = data as Record<string, unknown>;

    // Process Variants
    const rawVariants = (item.product_variants as Record<string, unknown>[]) || [];
    const variants = mapProductVariants(rawVariants);
    const activeDefaultVariant = variants.find(v => v.isDefault && v.isActive) || variants.find(v => v.isActive);

    if (!activeDefaultVariant) {
      return { data: null, error: 'Product has no active variants available.' };
    }

    // Process images
    const rawImages = ((item.product_images as Record<string, unknown>[]) || []).sort(
      (a: Record<string, unknown>, b: Record<string, unknown>) => (Number(a.display_order) || 0) - (Number(b.display_order) || 0)
    );

    const imageUrls: string[] = [];
    if (rawImages.length > 0) {
      try {
        const adminSupabase = getAdminSupabase();
        const pathsArray = rawImages
          .map(img => img.url as string)
          .filter(Boolean);

        if (pathsArray.length > 0) {
          const { data: signedData, error: signError } = await adminSupabase
            .storage
            .from('product-images')
            .createSignedUrls(pathsArray, 3600);

          if (!signError && signedData) {
            const signedUrlsMap: Record<string, string> = {};
            signedData.forEach((res) => {
              if (res.signedUrl && res.path) {
                signedUrlsMap[res.path] = res.signedUrl;
              }
            });
            rawImages.forEach(img => {
              const url = img.url as string;
              if (url && signedUrlsMap[url]) {
                imageUrls.push(signedUrlsMap[url]);
              }
            });
          }
        }
      } catch (e) {
        console.error('Error generating signed URLs for product:', e);
      }
    }

    const cat = item.categories as Record<string, string> | undefined;
    const dbCategorySlug = cat?.slug;
    const staticCategory = CATEGORIES.find(c => c.slug === dbCategorySlug);

    const product: Product = {
      id: String(item.id),
      productType: (item.product_type as 'simple' | 'variable') || 'simple',
      name: String(item.name),
      slug: String(item.slug),
      categoryId: staticCategory ? staticCategory.id : String(cat?.id),
      description: item.description ? String(item.description) : '',
      imageUrls,
      isActive: Boolean(item.is_active),

      // Legacy fields mapping to default active variant
      sku: activeDefaultVariant.sku,
      price: activeDefaultVariant.price,
      compareAtPrice: activeDefaultVariant.compareAtPrice,
      stockQuantity: activeDefaultVariant.stockQuantity,

      // New fields
      defaultVariantId: activeDefaultVariant.id,
      variants
    };

    return { data: product, error: null };
  } catch (err: unknown) {
    console.error('Unexpected error fetching product.', err);
    return { data: null, error: 'An unexpected error occurred while loading the product.' };
  }
}

export async function getProductsByIds(ids: string[]): Promise<{ data: Product[], error: string | null }> {
  await connection();
  if (!ids || ids.length === 0) return { data: [], error: null };

  try {
    const supabase = await createClient();

    const { data, error } = await supabase
      .from('products')
      .select(`
        id,
        name,
        slug,
        product_type,
        description,
        is_active,
        brand,
        material,
        country_of_origin,
        manufacturer_info,
        categories!inner(id, slug),
        product_images (url, display_order),
        product_variants (
          id,
          product_id,
          sku,
          attributes,
          price,
          compare_at_price,
            mrp,
            hsn_code,
            gst_rate,
          stock_quantity,
          is_default,
          is_active,
          weight_g,
          length_cm,
          width_cm,
          height_cm,
          is_fragile,
          moq,
          quantity_increment,
          unit_of_sale,
          pieces_per_unit,
          product_variant_price_tiers (
            min_quantity,
            unit_price
          )
        )
      `)
      .in('id', ids)
      .eq('is_active', true);

    if (error) {
      console.error('Database error fetching products by ids:', error.message);
      return { data: [], error: 'Unable to load products.' };
    }

    if (!data) return { data: [], error: null };

    // Extract all image paths to sign them in bulk
    const allImagePaths = new Set<string>();
    data.forEach((item: Record<string, unknown>) => {
      const images = (item.product_images as Record<string, unknown>[]) || [];
      images.forEach((img: Record<string, unknown>) => {
        if (typeof img.url === 'string') allImagePaths.add(img.url);
      });
    });

    const signedUrlsMap: Record<string, string> = {};
    if (allImagePaths.size > 0) {
      try {
        const adminSupabase = getAdminSupabase();
        const pathsArray = Array.from(allImagePaths);
        const { data: signedData, error: signError } = await adminSupabase
          .storage
          .from('product-images')
          .createSignedUrls(pathsArray, 3600);

        if (!signError && signedData) {
          signedData.forEach((res) => {
            if (res.signedUrl && res.path) {
              signedUrlsMap[res.path] = res.signedUrl;
            }
          });
        }
      } catch (e) {
        console.error('Error generating signed URLs:', e);
      }
    }

    const mappedData = data.map((item: Record<string, unknown>) => {
      // Process Variants
      const rawVariants = (item.product_variants as Record<string, unknown>[]) || [];
      const variants = mapProductVariants(rawVariants);

      const activeVariants = variants.filter(v => v.isActive).sort((a, b) => a.id.localeCompare(b.id));
      const activeDefaultVariant = activeVariants.find(v => v.isDefault) || activeVariants[0];

      if (!activeDefaultVariant) {
        return null;
      }

      const cat = item.categories as Record<string, string> | undefined;
      const dbCategorySlug = cat?.slug;
      const staticCategory = CATEGORIES.find(c => c.slug === dbCategorySlug);

      const rawImages = ((item.product_images as Record<string, unknown>[]) || []).sort(
        (a: Record<string, unknown>, b: Record<string, unknown>) => (Number(a.display_order) || 0) - (Number(b.display_order) || 0)
      );
      const imageUrls = rawImages
        .map((img: Record<string, unknown>) => typeof img.url === 'string' ? signedUrlsMap[img.url] : null)
        .filter(Boolean) as string[];

      return {
        id: String(item.id),
        productType: (item.product_type as 'simple' | 'variable') || 'simple',
        name: String(item.name),
        slug: String(item.slug),
        categoryId: staticCategory ? staticCategory.id : String(cat?.id),
        description: item.description ? String(item.description) : '',
        imageUrls,
        isActive: Boolean(item.is_active),

        // Legacy fields mapping to default active variant
        sku: activeDefaultVariant.sku,
        price: activeDefaultVariant.price,
        compareAtPrice: activeDefaultVariant.compareAtPrice,
        stockQuantity: activeDefaultVariant.stockQuantity,

        // New fields
        defaultVariantId: activeDefaultVariant.id,
        variants,

        brand: item.brand != null ? String(item.brand) : undefined,
        material: item.material != null ? String(item.material) : undefined,
        country_of_origin: item.country_of_origin != null ? String(item.country_of_origin) : undefined,
        manufacturer_info: item.manufacturer_info != null ? String(item.manufacturer_info) : undefined,
      };
    }).filter(Boolean) as Product[];

    return { data: mappedData, error: null };
  } catch (err: unknown) {
    console.error('Unexpected error fetching products by ids.', err);
    return { data: [], error: 'An unexpected error occurred.' };
  }
}

/**
 * Fetches active categories from Supabase.
 */
export async function getActiveCategories(): Promise<{ data: Category[], error: string | null }> {
  await connection();
  try {
    const supabase = getAdminSupabase();
    const { data, error } = await supabase
      .from('categories')
      .select('id, slug, title, description, is_active, image_path')
      .eq('is_active', true)
      .order('title', { ascending: true });

    if (error) {
      console.error('Database error fetching categories:', error.message);
      return { data: [], error: 'Unable to load categories. Please try again later.' };
    }

    if (!data) return { data: [], error: null };

    const allImagePaths = Array.from(new Set(data.map((item: Record<string, unknown>) => item.image_path).filter(Boolean))) as string[];
    const signedUrlsMap: Record<string, string> = {};

    if (allImagePaths.length > 0) {
      try {
        const adminSupabase = getAdminSupabase();
        const { data: signedData, error: signError } = await adminSupabase.storage
          .from('category-images')
          .createSignedUrls(allImagePaths, 3600);

        if (!signError && signedData) {
          signedData.forEach(res => {
            if (res.signedUrl && res.path) {
              signedUrlsMap[res.path] = res.signedUrl;
            }
          });
        }
      } catch (e) {
        console.error('Error generating signed URLs for categories:', e);
      }
    }

    // Default icon for newly created database categories
    const DefaultIcon = (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="12" cy="12" r="10"></circle>
        <path d="M8 14s1.5 2 4 2 4-2 4-2"></path>
        <line x1="9" y1="9" x2="9.01" y2="9"></line>
        <line x1="15" y1="9" x2="15.01" y2="9"></line>
      </svg>
    );

    const mappedCategories = data.map((item: Record<string, unknown>) => {
      // Find matching local config to preserve the existing native icon if available
      const staticCat = CATEGORIES.find(c => c.slug === String(item.slug));

      const imagePath = item.image_path as string | undefined;
      const imageUrl = imagePath && signedUrlsMap[imagePath] ? signedUrlsMap[imagePath] : undefined;

      return {
        id: String(item.id),
        slug: String(item.slug),
        title: String(item.title),
        description: item.description ? String(item.description) : (staticCat?.description || ''),
        icon: staticCat ? staticCat.icon : DefaultIcon,
        imageUrl: imageUrl || staticCat?.imageUrl
      };
    });

    return { data: mappedCategories, error: null };
  } catch (err: unknown) {
    console.error('Unexpected error fetching categories.', err);
    return { data: [], error: 'An unexpected error occurred while loading categories. Please try again later.' };
  }
}
