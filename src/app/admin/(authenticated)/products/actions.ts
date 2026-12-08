'use server';

import { createClient } from '@/utils/supabase/server';
import { requireAdminUser } from '@/lib/admin';
import { revalidatePath } from 'next/cache';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { getCanonicalAttributes } from '@/utils/attributes';
import { generateSlug } from '@/utils/slug';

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

export async function getProductImages(productId: string) {
  await requireAdminUser();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('product_images')
    .select('id, url, display_order')
    .eq('product_id', productId)
    .order('display_order', { ascending: true });

  if (error || !data) return { error: error?.message || 'Failed to load images' };

  const adminSupabase = getAdminSupabase();
  const paths = data.map(d => d.url);

  const signedUrlsMap: Record<string, string> = {};
  if (paths.length > 0) {
    const { data: signedData } = await adminSupabase.storage.from('product-images').createSignedUrls(paths, 3600);
    if (signedData) {
      signedData.forEach(res => {
        if (res.signedUrl && res.path) signedUrlsMap[res.path] = res.signedUrl;
      });
    }
  }

  const images = data.map(d => ({
    id: d.id,
    path: d.url,
    signedUrl: signedUrlsMap[d.url] || '',
    displayOrder: d.display_order
  }));

  return { images };
}

export async function saveProduct(formData: FormData) {
  try {
    await requireAdminUser(); // 1. Secure check
    const supabase = await createClient();

    const id = formData.get('id') as string;
    const name = formData.get('name') as string;
    const slug = formData.get('slug') as string;
    const oldSlug = formData.get('oldSlug') as string;
    const category_id = formData.get('categoryId') as string || null;
    const description = formData.get('description') as string;
    const priceStr = formData.get('price') as string;
    const compareAtPriceStr = formData.get('compareAtPrice') as string;
    const stockQuantityStr = formData.get('stockQuantity') as string;
    const stockReason = formData.get('stockReason') as string;
    const expectedStockStr = formData.get('expectedStock') as string;
    const variantId = formData.get('variantId') as string;
    const is_active = formData.get('isActive') === 'on';
    const productType = formData.get('productType') as string || 'simple';
    const variantsStr = formData.get('variants') as string;

    const brand = (formData.get('brand') as string) || null;
    const mrpStr = formData.get('mrp') as string;
    const hsnCodeStr = formData.get('hsnCode') as string;
    const gstRateStr = formData.get('gstRate') as string;
    const costPriceStr = formData.get('costPrice') as string;
    const material = (formData.get('material') as string) || null;
    const country_of_origin = (formData.get('countryOfOrigin') as string) || null;
    const manufacturer_info = (formData.get('manufacturerInfo') as string) || null;

    const weight_g_str = formData.get('weight_g') as string;
    const length_cm_str = formData.get('length_cm') as string;
    const width_cm_str = formData.get('width_cm') as string;
    const height_cm_str = formData.get('height_cm') as string;
    const is_fragile = formData.get('isFragile') === 'on';

    const deletedImagesStr = formData.get('deletedImages') as string;
    const deletedImages = deletedImagesStr ? JSON.parse(deletedImagesStr) : [];
    const imageOrdersStr = formData.get('imageOrders') as string;
    const imageOrders = imageOrdersStr ? JSON.parse(imageOrdersStr) : []; // [{id?: string, isNew: boolean, index: number}]

    const imageFiles = formData.getAll('images') as File[];
    const primaryImageIndexStr = formData.get('primaryImageIndex') as string;
    const primaryImageIndex = parseInt(primaryImageIndexStr, 10) || 0;

    const validImageFiles = imageFiles.filter(f => f instanceof File && f.size > 0);
    const MAX_FILES = 10;
    const MAX_SIZE_MB = 5;
    const VALID_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];

    if (validImageFiles.length > MAX_FILES) {
      return { error: `You can only upload up to ${MAX_FILES} images at once.` };
    }

    for (const file of validImageFiles) {
      if (!VALID_TYPES.includes(file.type)) {
        return { error: `Invalid file type for ${file.name}. Only JPEG, PNG, WebP, and AVIF are allowed.` };
      }
      if (file.size > MAX_SIZE_MB * 1024 * 1024) {
        return { error: `File ${file.name} exceeds the ${MAX_SIZE_MB}MB size limit.` };
      }
    }

    if (!name || (id && !slug)) {
      return { error: 'Name is required (and Slug for existing products).' };
    }

    if (productType === 'simple') {
      if (!priceStr || !stockQuantityStr) {
        return { error: 'Price and Stock Quantity are required.' };
      }
    } else {
      if (!variantsStr) {
        return { error: 'Variants are required for a variable product.' };
      }
    }

    if (name.length > 255) {
      return { error: 'Text fields exceed maximum allowed length.' };
    }

    const price = priceStr ? Number(priceStr) : 0;
    const compare_at_price = compareAtPriceStr ? Number(compareAtPriceStr) : null;
    const expectedStock = expectedStockStr ? Number(expectedStockStr) : null;
    const stock_quantity = stockQuantityStr ? Number(stockQuantityStr) : 0;

    let weight_g: number | null = null;
    let length_cm: number | null = null;
    let width_cm: number | null = null;
    let height_cm: number | null = null;

    if (weight_g_str) {
      weight_g = Number(weight_g_str);
      if (!Number.isFinite(weight_g) || weight_g <= 0) return { error: 'Weight must be a valid number greater than 0.' };
    }
    if (length_cm_str || width_cm_str || height_cm_str) {
      length_cm = length_cm_str ? Number(length_cm_str) : null;
      width_cm = width_cm_str ? Number(width_cm_str) : null;
      height_cm = height_cm_str ? Number(height_cm_str) : null;
      if (length_cm === null || width_cm === null || height_cm === null) {
        return { error: 'All three dimensions (length, width, height) must be provided together, or none at all.' };
      }
      if (!Number.isFinite(length_cm) || length_cm <= 0 || !Number.isFinite(width_cm) || width_cm <= 0 || !Number.isFinite(height_cm) || height_cm <= 0) {
        return { error: 'Dimensions must be valid numbers greater than 0.' };
      }
    }

    if (productType === 'simple') {
      if (!Number.isFinite(price) || price < 0) return { error: 'Price must be a valid non-negative number.' };
      if (compare_at_price !== null && (!Number.isFinite(compare_at_price) || compare_at_price < 0)) return { error: 'Compare-at price must be a valid non-negative number.' };
      if (!Number.isInteger(stock_quantity) || stock_quantity < 0 || stock_quantity > 2147483647) return { error: 'Stock quantity must be a valid non-negative integer.' };
      if (expectedStock !== null && (!Number.isInteger(expectedStock) || expectedStock < 0 || expectedStock > 2147483647)) return { error: 'Expected stock must be a valid non-negative integer.' };

      if (id && expectedStock !== null && stock_quantity !== expectedStock && (!stockReason || stockReason.trim() === '')) {
        return { error: 'A reason for stock adjustment is required when stock quantity changes.' };
      }
    }

    let productId = id;
    let finalVariantId = variantId;

    if (productType === 'variable') {
      const parsedVariants = JSON.parse(variantsStr);
      if (!Array.isArray(parsedVariants) || parsedVariants.length === 0) {
        return { error: 'At least one variant must be defined.' };
      }

      for (const v of parsedVariants) {
        if (v.weight_g) {
          const w = Number(v.weight_g);
          if (!Number.isFinite(w) || w <= 0) return { error: 'Variant weight must be a valid number greater than 0.' };
        }
        if (v.length_cm || v.width_cm || v.height_cm) {
          if (!v.length_cm || !v.width_cm || !v.height_cm) {
            return { error: 'All three dimensions (length, width, height) must be provided together, or none at all for a variant.' };
          }
          const l = Number(v.length_cm);
          const w = Number(v.width_cm);
          const h = Number(v.height_cm);
          if (!Number.isFinite(l) || l <= 0 || !Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) {
            return { error: 'Variant dimensions must be valid numbers greater than 0.' };
          }
        }
      }

      const seen = new Set();
      for (const v of parsedVariants) {
        if (v.hsnCode && String(v.hsnCode).trim() !== '') {
          if (!/^(\d{4}|\d{6}|\d{8})$/.test(String(v.hsnCode).trim())) {
             return { error: 'Variant HSN code must be exactly 4, 6, or 8 digits.' };
          }
        }
        if (v.is_active) {
          const key = getCanonicalAttributes(v.attributes);
          if (key === null) {
            return { error: 'Variant attributes cannot be blank or contain duplicate normalized names.' };
          }
          if (seen.has(key)) {
            return { error: 'Duplicate active variant combinations are not allowed.' };
          }
          seen.add(key);
        }
      }

      const defaultCount = parsedVariants.filter(v => v.is_default).length;
      if (defaultCount !== 1) {
        return { error: 'Exactly one variant must be selected as default.' };
      }

      if (id) {
        const { data, error: varError } = await supabase.rpc('save_variable_product_v4', {
          p_product_id: id,
          p_name: name,
          p_slug: slug,
          p_category_id: category_id,
          p_description: description || null,
          p_is_active: is_active,
          p_brand: brand,
          p_material: material,
          p_country_of_origin: country_of_origin,
          p_manufacturer_info: manufacturer_info,
          p_variants: parsedVariants
        });

        if (varError) {
          return { error: varError.message };
        }
        productId = data.product_id;
      } else {
        const baseSlug = generateSlug(name) || 'product';
        let currentSlug = baseSlug;
        let suffix = 2;
        let inserted = false;
        const MAX_RETRIES = 10;

        while (!inserted && suffix <= MAX_RETRIES + 1) {
          const { data, error: varError } = await supabase.rpc('save_variable_product_v4', {
            p_product_id: null,
            p_name: name,
            p_slug: currentSlug,
            p_category_id: category_id,
            p_description: description || null,
            p_is_active: is_active,
            p_brand: brand,
            p_material: material,
            p_country_of_origin: country_of_origin,
            p_manufacturer_info: manufacturer_info,
            p_variants: parsedVariants
          });

          if (varError) {
            const isSlugConflict = varError.code === '23505' && (
              varError.message?.includes('products_slug_key') ||
              ((varError as unknown) as { details?: string }).details?.includes('products_slug_key')
            );
            if (isSlugConflict) {
              currentSlug = `${baseSlug}-${suffix}`;
              suffix++;
            } else {
              return { error: varError.message };
            }
          } else {
            productId = data.product_id;
            inserted = true;
          }
        }
        if (!inserted) return { error: 'Could not generate a unique slug after maximum attempts.' };
      }
    } else {
      if (id) {
        if (!variantId) return { error: 'Variant ID is missing.' };

        const moqStr = formData.get('moq');
        const moq = moqStr ? parseInt(moqStr.toString(), 10) : 1;
        const qtyIncStr = formData.get('quantityIncrement');
        const quantity_increment = qtyIncStr ? parseInt(qtyIncStr.toString(), 10) : 1;
        const unit_of_sale = (formData.get('unitOfSale') as string) || 'piece';
        const ppuStr = formData.get('piecesPerUnit');
        const pieces_per_unit = ppuStr ? parseInt(ppuStr.toString(), 10) : 1;
        const priceTiersStr = formData.get('priceTiers') as string;
        let price_tiers: Record<string, unknown>[] = [];
        const p_mrp = mrpStr ? Number(mrpStr) : null;
        const p_hsn_code = hsnCodeStr && hsnCodeStr.trim() !== '' ? hsnCodeStr.trim() : null;
        if (p_hsn_code && !/^(\d{4}|\d{6}|\d{8})$/.test(p_hsn_code)) {
            return { error: 'HSN code must be exactly 4, 6, or 8 digits.' };
        }
        const p_gst_rate = gstRateStr ? Number(gstRateStr) : null;
        const p_cost_price = costPriceStr ? Number(costPriceStr) : null;

        if (priceTiersStr) {
          try {
             const rawTiers = JSON.parse(priceTiersStr);
             price_tiers = rawTiers.map((t: Record<string, string>) => ({
                 min_quantity: parseInt(t.minQuantity, 10),
                 unit_price: parseFloat(t.unitPrice)
             }));
          } catch {
             return { error: 'Invalid price tiers format.' };
          }
        }

        const { error: updateError } = await supabase.rpc('update_simple_product_and_variant_v4', {
          p_product_id: id,
          p_variant_id: variantId,
          p_name: name,
          p_category_id: category_id,
          p_description: description || null,
          p_price: price,
          p_compare_at_price: compare_at_price,
          p_is_active: is_active,
          p_expected_stock: expectedStock,
          p_target_stock: stock_quantity,
          p_stock_reason: stockReason,
          p_brand: brand,
          p_material: material,
          p_country_of_origin: country_of_origin,
          p_manufacturer_info: manufacturer_info,
          p_weight_g: weight_g,
          p_length_cm: length_cm,
          p_width_cm: width_cm,
          p_height_cm: height_cm,
          p_is_fragile: is_fragile,
          p_moq: moq,
          p_quantity_increment: quantity_increment,
          p_unit_of_sale: unit_of_sale,
          p_pieces_per_unit: pieces_per_unit,
          p_price_tiers: price_tiers,
          p_mrp,
          p_hsn_code,
          p_gst_rate,
          p_cost_price
        });

        if (updateError) {
          return { error: updateError.message };
        }
      } else {
        const baseSlug = generateSlug(name) || 'product';
        let currentSlug = baseSlug;
        let suffix = 2;
        let inserted = false;
        const MAX_RETRIES = 10;

        const moqStr = formData.get('moq');
        const moq = moqStr ? parseInt(moqStr.toString(), 10) : 1;
        const qtyIncStr = formData.get('quantityIncrement');
        const quantity_increment = qtyIncStr ? parseInt(qtyIncStr.toString(), 10) : 1;
        const unit_of_sale = (formData.get('unitOfSale') as string) || 'piece';
        const ppuStr = formData.get('piecesPerUnit');
        const pieces_per_unit = ppuStr ? parseInt(ppuStr.toString(), 10) : 1;
        const priceTiersStr = formData.get('priceTiers') as string;
        let price_tiers: Record<string, unknown>[] = [];
        const p_mrp = mrpStr ? Number(mrpStr) : null;
        const p_hsn_code = hsnCodeStr && hsnCodeStr.trim() !== '' ? hsnCodeStr.trim() : null;
        if (p_hsn_code && !/^(\d{4}|\d{6}|\d{8})$/.test(p_hsn_code)) {
            return { error: 'HSN code must be exactly 4, 6, or 8 digits.' };
        }
        const p_gst_rate = gstRateStr ? Number(gstRateStr) : null;
        const p_cost_price = costPriceStr ? Number(costPriceStr) : null;

        if (priceTiersStr) {
          try {
             const rawTiers = JSON.parse(priceTiersStr);
             price_tiers = rawTiers.map((t: Record<string, string>) => ({
                 min_quantity: parseInt(t.minQuantity, 10),
                 unit_price: parseFloat(t.unitPrice)
             }));
          } catch {
             return { error: 'Invalid price tiers format.' };
          }
        }

        while (!inserted && suffix <= MAX_RETRIES + 1) {
          const { data, error } = await supabase.rpc('create_simple_product_with_variant_v4', {
            p_name: name,
            p_slug: currentSlug,
            p_category_id: category_id,
            p_description: description || null,
            p_price: price,
            p_compare_at_price: compare_at_price,
            p_stock_quantity: stock_quantity,
            p_is_active: is_active,
            p_brand: brand,
            p_material: material,
            p_country_of_origin: country_of_origin,
            p_manufacturer_info: manufacturer_info,
            p_weight_g: weight_g,
            p_length_cm: length_cm,
            p_width_cm: width_cm,
            p_height_cm: height_cm,
            p_is_fragile: is_fragile,
            p_moq: moq,
            p_quantity_increment: quantity_increment,
            p_unit_of_sale: unit_of_sale,
            p_pieces_per_unit: pieces_per_unit,
            p_price_tiers: price_tiers,
            p_mrp: p_mrp,
            p_hsn_code: p_hsn_code,
            p_gst_rate: p_gst_rate,
            p_cost_price: p_cost_price
          });

          if (error) {
            const isSlugConflict = error.code === '23505' && (
              error.message?.includes('products_slug_key') ||
              ((error as unknown) as { details?: string }).details?.includes('products_slug_key')
            );
            if (isSlugConflict) {
              currentSlug = `${baseSlug}-${suffix}`;
              suffix++;
            } else if (error.code === '23502' && error.message?.includes('sku')) {
              return { error: 'SKU generation is not configured. Please ensure database migration 0004 is applied.' };
            } else {
              return { error: error.message };
            }
          } else {
            productId = data.product_id;
            finalVariantId = data.variant_id;
            inserted = true;
          }
        }
        if (!inserted) return { error: 'Could not generate a unique slug after maximum attempts.' };
      }
    }

    const imageErrors: string[] = [];

    // Handle existing image deletion
    if (deletedImages.length > 0 && productId) {
      const { data: imagesToDelete, error: selectError } = await supabase
        .from('product_images')
        .select('url')
        .eq('product_id', productId)
        .in('id', deletedImages);

      if (selectError) {
        imageErrors.push('Failed to verify images for deletion.');
      } else if (imagesToDelete && imagesToDelete.length > 0) {
        const paths = imagesToDelete.map(img => img.url);
        const { error: storageError } = await supabase.storage.from('product-images').remove(paths);
        if (storageError) {
           imageErrors.push('Failed to remove some images from storage.');
        } else {
           const { error: deleteError } = await supabase.from('product_images').delete().eq('product_id', productId).in('id', deletedImages);
           if (deleteError) {
             imageErrors.push('Failed to remove some image records from database.');
           }
        }
      }
    }

    // Handle new uploads and reordering
    let uploadIndex = 0;
    for (let i = 0; i < imageOrders.length; i++) {
      const orderDef = imageOrders[i];
      let order = i;
      if (i === primaryImageIndex) {
        order = 0; // The primary image should have display_order 0, others > 0
      } else if (i < primaryImageIndex && primaryImageIndex > 0) {
        order = i + 1; // shift others down
      }

      if (orderDef.isNew) {
        const file = validImageFiles[uploadIndex++];
        if (file) {
          const fileExt = file.name.split('.').pop()?.toLowerCase() || '';
          const nameWithoutExt = file.name.substring(0, file.name.lastIndexOf('.')) || file.name;
          const safeFilename = nameWithoutExt.replace(/[^a-zA-Z0-9]/g, '_');
          const path = `${productId}/${Date.now()}_${i}_${safeFilename}.${fileExt}`;

          const { data: uploadData, error: uploadError } = await supabase.storage
            .from('product-images')
            .upload(path, file);

          if (uploadError || !uploadData) {
            imageErrors.push(`Failed to upload image ${file.name}.`);
          } else {
            const { error: insertError } = await supabase.from('product_images').insert({
              product_id: productId,
              url: uploadData.path,
              alt_text: name,
              display_order: order
            });
            if (insertError) imageErrors.push(`Failed to save image record for ${file.name}.`);
          }
        }
      } else if (orderDef.id) {
        // Update existing image order scoped to product
        const { error: updateOrderError } = await supabase.from('product_images')
          .update({ display_order: order })
          .eq('id', orderDef.id)
          .eq('product_id', productId);
        if (updateOrderError) imageErrors.push(`Failed to update display order for image ${orderDef.id}.`);
      }
    }

    revalidatePath('/admin/products');
    revalidatePath('/products');
    revalidatePath('/');
    revalidatePath('/products/[slug]', 'page');
    revalidatePath('/categories/[slug]', 'page');

    if (oldSlug && oldSlug !== slug) {
       revalidatePath(`/products/${oldSlug}`);
    }
    revalidatePath(`/products/${slug}`);

    if (imageErrors.length > 0) {
      return {
        error: `Product saved successfully, but some image operations failed: ${imageErrors.join(' ')}`,
        productId,
        variantId: finalVariantId
      };
    }

    return { success: true };
  } catch (e: unknown) {
    if (e && typeof e === 'object' && 'digest' in e && typeof e.digest === 'string' && e.digest.startsWith('NEXT_REDIRECT')) {
      throw e;
    }
    console.error('Error saving product:', e);
    return { error: 'An unexpected error occurred while saving.' };
  }
}
