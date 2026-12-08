'use server';

import { getProductsByIds } from '@/lib/data';
import { createClient } from '@/utils/supabase/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { connection } from 'next/server';

export async function getCartProducts(productIds: string[]) {
  if (!productIds || productIds.length === 0) {
    return { data: [], error: null };
  }

  // Reuse the securely implemented data fetching layer.
  return await getProductsByIds(productIds);
}

function getAdminSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createSupabaseClient(url, key);
}

export interface CartVariantDetails {
  variantId: string;
  productId: string;
  productName: string;
  productSlug: string;
  sku: string;
  attributes: Record<string, string>;
  price: number;
  compareAtPrice: number | null;
  stockQuantity: number;
  productActive: boolean;
  variantActive: boolean;
  imageUrls: string[];
  moq: number;
  quantityIncrement: number;
  unitOfSale: string;
  piecesPerUnit: number;
  priceTiers: { minQuantity: number; unitPrice: number }[];
}

export async function getCartVariants(variantIds: string[]): Promise<{ data: CartVariantDetails[], error: string | null }> {
  await connection();
  if (!variantIds || variantIds.length === 0) {
    return { data: [], error: null };
  }

  try {
    const supabase = await createClient();

    const { data, error } = await supabase
      .from('product_variants')
      .select(`
        id,
        product_id,
        sku,
        attributes,
        price,
        compare_at_price,
        stock_quantity,
        is_active,
        moq,
        quantity_increment,
        unit_of_sale,
        pieces_per_unit,
        product_variant_price_tiers (
          min_quantity,
          unit_price
        ),
        products!inner (
          name,
          slug,
          is_active,
          product_images (url, display_order)
        )
      `)
      .in('id', variantIds);

    if (error) {
      console.error('Database error fetching cart variants:', error.message);
      return { data: [], error: 'Unable to load cart items.' };
    }

    if (!data) return { data: [], error: null };

    const allImagePaths = new Set<string>();
    data.forEach((v: Record<string, unknown>) => {
      const product = v.products as Record<string, unknown> | undefined;
      if (product && Array.isArray(product.product_images)) {
         product.product_images.forEach((img: Record<string, unknown>) => {
           if (typeof img.url === 'string') allImagePaths.add(img.url);
         });
      }
    });

    const signedUrlsMap: Record<string, string> = {};
    const adminSupabase = getAdminSupabase();
    if (allImagePaths.size > 0 && adminSupabase) {
      try {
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

    const result = data.map((v: Record<string, unknown>) => {
      const product = v.products as Record<string, unknown>;
      const rawImages = (Array.isArray(product.product_images) ? product.product_images as Record<string, unknown>[] : []).sort(
        (a, b) => (Number(a.display_order) || 0) - (Number(b.display_order) || 0)
      );
      const imageUrls = rawImages.map((img) => typeof img.url === 'string' ? signedUrlsMap[img.url] : null).filter(Boolean) as string[];

      const tiers = (v.product_variant_price_tiers as Record<string, unknown>[]) || [];
      return {
        variantId: String(v.id),
        productId: String(v.product_id),
        productName: String(product.name),
        productSlug: String(product.slug),
        sku: String(v.sku),
        attributes: (v.attributes as Record<string, string>) || {},
        price: Number(v.price),
        compareAtPrice: v.compare_at_price !== null ? Number(v.compare_at_price) : null,
        stockQuantity: Number(v.stock_quantity),
        productActive: Boolean(product.is_active),
        variantActive: Boolean(v.is_active),
        imageUrls,
        moq: v.moq != null ? Number(v.moq) : 1,
        quantityIncrement: v.quantity_increment != null ? Number(v.quantity_increment) : 1,
        unitOfSale: v.unit_of_sale ? String(v.unit_of_sale) : 'piece',
        piecesPerUnit: v.pieces_per_unit != null ? Number(v.pieces_per_unit) : 1,
        priceTiers: tiers.map(t => ({
          minQuantity: Number(t.min_quantity),
          unitPrice: Number(t.unit_price)
        }))
      };
    });

    return { data: result, error: null };
  } catch (err: unknown) {
    console.error('Unexpected error fetching cart variants.', err);
    return { data: [], error: 'An unexpected error occurred.' };
  }
}

export async function migrateLegacyCartAction(legacyItems: {productId: string, quantity: number}[]) {
   const productIds = legacyItems.map(i => i.productId);
   const { data } = await getProductsByIds(productIds);
   const newItems = [];
   const messages = [];
   const processed = new Set(); // Prevent duplicates

   for (const item of legacyItems) {
      if (processed.has(item.productId)) continue;
      processed.add(item.productId);

      const product = data.find(p => p.id === item.productId);
      if (!product || !product.isActive) {
         messages.push(`A product in your cart is no longer available and was removed.`);
         continue;
      }

      const activeVariants = product.variants.filter(v => v.isActive);
      if (activeVariants.length === 1) {
          const variant = activeVariants[0];
          const stock = variant.stockQuantity;
          if (stock < 1) {
             messages.push(`${product.name} is currently out of stock and was removed from your cart.`);
             continue;
          }
          const validQty = Math.min(item.quantity, stock);
          if (validQty < item.quantity) {
             messages.push(`The requested quantity for ${product.name} was reduced due to limited stock.`);
          }
          newItems.push({
             productId: product.id,
             variantId: variant.id,
             quantity: validQty
          });
      } else if (activeVariants.length > 1) {
          messages.push(`${product.name} requires variant selection and was removed from your cart. Please add it again.`);
      } else {
          messages.push(`${product.name} is no longer available and was removed.`);
      }
   }

   return { items: newItems, messages };
}
