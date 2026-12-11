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
      archived_at,
      category_id,
      brand,
      material,
      country_of_origin,
      manufacturer_info,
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
          mrp,
          hsn_code,
          gst_rate,
        stock_quantity,
        is_default,
        is_active,
        attributes,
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
    .order('created_at', { ascending: false });

  // Fetch categories for the form
  const { data: categoriesData, error: categoriesError } = await supabase
    .from('categories')
    .select('id, title')
    .order('title', { ascending: true });

  const { data: costsData, error: costsError } = await supabase.from('product_variant_costs').select('variant_id, cost_price');
    if (costsError) {
        throw new Error("Failed to retrieve product variant costs. Aborting to prevent data loss.");
    }
    const costsMap = new Map((costsData || []).map(c => [c.variant_id, c.cost_price]));

    const productIds = (productsData || []).map((p: Record<string, unknown>) => String(p.id));
    const eligibilityMap = new Map<string, Product['deletionEligibility']>();
    if (productIds.length > 0) {
      const { data: eligibilityData, error: eligibilityError } = await supabase.rpc('get_products_deletion_eligibility', {
        p_product_ids: productIds,
      });
      if (!eligibilityError && Array.isArray(eligibilityData)) {
        for (const item of eligibilityData as Array<Record<string, unknown>>) {
          if (item && item.product_id) {
            eligibilityMap.set(String(item.product_id), {
              eligible: Boolean(item.eligible),
              reasons: Array.isArray(item.reasons) ? item.reasons.map(String) : [],
              has_stock: Boolean(item.has_stock),
              has_inventory_movements: Boolean(item.has_inventory_movements),
              has_inventory_reservations: Boolean(item.has_inventory_reservations),
              has_order_history: Boolean(item.has_order_history),
            });
          }
        }
      }
    }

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
      archived_at: p.archived_at ? String(p.archived_at) : null,
      deletionEligibility: eligibilityMap.get(String(p.id)),
      category_id: p.category_id ? String(p.category_id) : null,
      categories: Array.isArray(p.categories) ? p.categories[0] : (p.categories || null),
      featuredImage,
      brand: p.brand ? String(p.brand) : null,
      material: p.material ? String(p.material) : null,
      country_of_origin: p.country_of_origin ? String(p.country_of_origin) : null,
      manufacturer_info: p.manufacturer_info ? String(p.manufacturer_info) : null,

      // Default Variant Mapping
      variantId: defaultVariant ? String(defaultVariant.id) : '',
      price: defaultVariant ? Number(defaultVariant.price) : 0,
      compare_at_price: defaultVariant && defaultVariant.compare_at_price !== null && defaultVariant.compare_at_price !== undefined ? Number(defaultVariant.compare_at_price) : null,
      stock_quantity: defaultVariant ? Number(defaultVariant.stock_quantity) : 0,
        mrp: defaultVariant && defaultVariant.mrp != null ? Number(defaultVariant.mrp) : null,
        hsn_code: defaultVariant && defaultVariant.hsn_code != null ? String(defaultVariant.hsn_code) : null,
        gst_rate: defaultVariant && defaultVariant.gst_rate != null ? Number(defaultVariant.gst_rate) : null,
        cost_price: defaultVariant && costsMap.get(String(defaultVariant.id)) != null ? Number(costsMap.get(String(defaultVariant.id))) : null,

      variants: rawVariants.map(v => {
          const tiers = (v.product_variant_price_tiers as Record<string, unknown>[]) || [];
          const costPriceRaw = costsMap.get(String(v.id));
          const costPriceVal = costPriceRaw !== null && costPriceRaw !== undefined ? Number(costPriceRaw) : null;
          return {
            id: String(v.id),
            sku: String(v.sku),
            price: Number(v.price),
            compare_at_price: v.compare_at_price !== null && v.compare_at_price !== undefined ? Number(v.compare_at_price) : null,
            mrp: v.mrp !== null && v.mrp !== undefined ? Number(v.mrp) : null,
            hsn_code: v.hsn_code ? String(v.hsn_code) : null,
            gst_rate: v.gst_rate !== null && v.gst_rate !== undefined ? Number(v.gst_rate) : null,
            cost_price: costPriceVal,
          stock_quantity: Number(v.stock_quantity),
          is_default: Boolean(v.is_default),
          is_active: Boolean(v.is_active),
          attributes: (v.attributes as Record<string, string>) || {},
          weight_g: v.weight_g != null ? Number(v.weight_g) : null,
          length_cm: v.length_cm != null ? Number(v.length_cm) : null,
          width_cm: v.width_cm != null ? Number(v.width_cm) : null,
          height_cm: v.height_cm != null ? Number(v.height_cm) : null,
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
      })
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
