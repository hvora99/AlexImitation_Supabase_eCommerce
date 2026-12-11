'use server';

import { getProductsByIds } from '@/lib/data';
import { createClient } from '@/utils/supabase/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { connection } from 'next/server';
import { mapCartVariantDetails, type CartVariantDetails } from '@/lib/variant-mappers';
import { parseShippingQuoteFromRpc, type ShippingQuote } from '@/lib/shipping';

export type { CartVariantDetails, ShippingQuote };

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
        mrp,
        hsn_code,
        gst_rate,
        stock_quantity,
        is_active,
        moq,
        quantity_increment,
        unit_of_sale,
        pieces_per_unit,
        weight_g,
        product_variant_price_tiers (
          min_quantity,
          unit_price
        ),
        products!inner (
          name,
          slug,
          is_active,
          archived_at,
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

    const result = data.map((v: Record<string, unknown>) =>
      mapCartVariantDetails(v, signedUrlsMap)
    );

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

export async function getShippingQuoteAction(
  items: Array<{ productId: string; variantId: string; quantity: number }>
): Promise<{ data: ShippingQuote | null; error: string | null }> {
  await connection();

  try {
    const payload = (Array.isArray(items) ? items : [])
      .filter(
        (item) =>
          item &&
          typeof item.productId === 'string' &&
          typeof item.variantId === 'string' &&
          typeof item.quantity === 'number' &&
          Number.isInteger(item.quantity) &&
          item.quantity > 0
      )
      .map((item) => ({
        product_id: item.productId,
        variant_id: item.variantId,
        quantity: item.quantity,
      }));

    const supabase = await createClient();
    const { data, error } = await supabase.rpc('get_shipping_quote', {
      p_items: payload,
    });

    if (error) {
      console.error('Database error calculating shipping quote:', error.message);
      return { data: null, error: 'Shipping calculation is currently unavailable.' };
    }

    return { data: parseShippingQuoteFromRpc(data), error: null };
  } catch (err: unknown) {
    console.error('Unexpected error calculating shipping quote:', err);
    return { data: null, error: 'Shipping calculation is currently unavailable.' };
  }
}
