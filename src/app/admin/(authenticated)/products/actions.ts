'use server';

import { createClient } from '@/utils/supabase/server';
import { requireAdminUser } from '@/lib/admin';
import { revalidatePath } from 'next/cache';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { getCanonicalAttributes } from '@/utils/attributes';
import { generateSlug } from '@/utils/slug';
import {
  cleanupOrphanProductImages,
  replaceProductImagesViaRpc,
  validateProductImageOrdersInput,
  type ProductImageCleanupClient,
  type ProductImageRpcClient,
} from '@/lib/product-image-cleanup';
import {
  MAX_PRODUCT_IMAGES,
  RFC4122_UUID_REGEX,
  resolveCreationReconciliation,
  uploadSingleProductImage,
  type CreationAttemptFingerprint,
  type CreationAttemptRecord,
  type ExpectedProductImageSnapshotEntry,
  type ProductReconciliationCandidate,
} from '@/lib/product-images';

const CREATION_ATTEMPT_TTL_MS = 30 * 60 * 1000;
const CREATION_ATTEMPT_MAX_ENTRIES = 500;

const globalForCreateAttempts = globalThis as typeof globalThis & {
  __alexProductCreateAttempts?: Map<string, CreationAttemptRecord>;
};

function getCreationAttemptLedger(): Map<string, CreationAttemptRecord> {
  if (!globalForCreateAttempts.__alexProductCreateAttempts) {
    globalForCreateAttempts.__alexProductCreateAttempts = new Map();
  }
  const map = globalForCreateAttempts.__alexProductCreateAttempts;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (now - v.startedAtMs > CREATION_ATTEMPT_TTL_MS) {
      map.delete(k);
    }
  }
  while (map.size > CREATION_ATTEMPT_MAX_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
  return map;
}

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

function revalidateProductCatalogPaths(slug?: string | null, oldSlug?: string | null) {
  revalidatePath('/admin');
  revalidatePath('/admin/products');
  revalidatePath('/products');
  revalidatePath('/');
  revalidatePath('/products/[slug]', 'page');
  revalidatePath('/categories/[slug]', 'page');

  if (oldSlug && oldSlug !== slug) {
    revalidatePath(`/products/${oldSlug}`);
  }
  if (slug) {
    revalidatePath(`/products/${slug}`);
  }
}

export async function getProductImages(productId: string) {
  await requireAdminUser();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('product_images')
    .select('id, url, display_order')
    .eq('product_id', productId)
    .order('display_order', { ascending: true })
    .order('id', { ascending: true });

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

  const images = data.map((d, idx) => ({
    id: d.id,
    path: d.url,
    signedUrl: signedUrlsMap[d.url] || '',
    displayOrder: d.display_order ?? idx,
  }));

  const expectedImages: ExpectedProductImageSnapshotEntry[] = data.map((d, idx) => ({
    id: d.id,
    display_order: d.display_order ?? idx,
  }));

  return { images, expectedImages };
}

export async function uploadProductImageAction(formData: FormData) {
  try {
    await requireAdminUser();
    const supabase = await createClient();

    const file = formData.get('file');
    if (!(file instanceof File)) {
      return { error: 'No image file provided for upload.' };
    }

    const productIdRaw = formData.get('productId');
    const productId = typeof productIdRaw === 'string' && productIdRaw.trim() ? productIdRaw.trim() : null;

    // Inspect binary header + size before allocating/uploading full payload beyond limit
    const bytes = new Uint8Array(await file.arrayBuffer());
    return await uploadSingleProductImage({
      storage: supabase.storage,
      file: {
        name: file.name,
        size: file.size,
        type: file.type,
        bytes,
      },
      productId,
    });
  } catch (e: unknown) {
    if (e && typeof e === 'object' && 'digest' in e && typeof e.digest === 'string' && e.digest.startsWith('NEXT_REDIRECT')) {
      throw e;
    }
    console.error('Error uploading product image:', e);
    return { error: 'An unexpected error occurred while uploading the image.' };
  }
}

export interface HydratedVariantSummary {
  id: string;
  sku: string;
  attributes: Record<string, string>;
  stock_quantity: number;
  is_default: boolean;
  is_active: boolean;
}

async function hydratePersistedProductSummary(
  supabase: Awaited<ReturnType<typeof createClient>>,
  productId: string,
  fallbackSlug: string,
  fallbackVariantId = ''
): Promise<{
  slug: string;
  sku: string;
  variantId: string;
  variants: HydratedVariantSummary[];
}> {
  const [{ data: productRow }, { data: variantRows }] = await Promise.all([
    supabase
      .from('products')
      .select('id, slug')
      .eq('id', productId)
      .maybeSingle(),
    supabase
      .from('product_variants')
      .select('id, sku, attributes, stock_quantity, is_default, is_active')
      .eq('product_id', productId),
  ]);

  const variants: HydratedVariantSummary[] = Array.isArray(variantRows)
    ? variantRows.map((v) => ({
        id: String(v.id),
        sku: String(v.sku || ''),
        attributes:
          v.attributes && typeof v.attributes === 'object'
            ? (v.attributes as Record<string, string>)
            : {},
        stock_quantity: typeof v.stock_quantity === 'number' ? v.stock_quantity : 0,
        is_default: Boolean(v.is_default),
        is_active: Boolean(v.is_active),
      }))
    : [];

  const defaultVariant =
    variants.find((v) => v.is_default) ||
    variants.find((v) => v.id === fallbackVariantId) ||
    variants[0];

  return {
    slug: productRow?.slug || fallbackSlug,
    sku: defaultVariant?.sku || '',
    variantId: defaultVariant?.id || fallbackVariantId,
    variants,
  };
}

export async function attachProductImagesAction({
  productId,
  altText,
  imageOrders,
  expectedImages,
  deletedImages,
  slug,
  oldSlug,
}: {
  productId: string;
  altText: string;
  imageOrders: unknown;
  expectedImages: unknown;
  deletedImages: unknown;
  slug?: string | null;
  oldSlug?: string | null;
}) {
  try {
    await requireAdminUser();
    if (!productId || !RFC4122_UUID_REGEX.test(productId)) {
      return { error: 'Valid product ID is required to save images.' };
    }

    const validation = validateProductImageOrdersInput({
      imageOrders,
      deletedImages,
      expectedImages,
      productId,
      hasExistingProduct: true,
      maxImages: MAX_PRODUCT_IMAGES,
    });

    if (!validation.valid) {
      return { error: validation.error };
    }

    const supabase = await createClient();
    const rpcResult = await replaceProductImagesViaRpc({
      supabase: supabase as unknown as ProductImageRpcClient,
      productId,
      altText,
      orders: validation.orders,
      expectedSnapshot: validation.expectedSnapshot,
      deletedIds: validation.deletedIds,
      maxImages: MAX_PRODUCT_IMAGES,
    });

    revalidateProductCatalogPaths(slug, oldSlug);

    if (!rpcResult.success) {
      return {
        error: rpcResult.error || 'Failed to save product images.',
        isStaleEdit: rpcResult.isStaleEdit,
      };
    }

    const refreshed = await getProductImages(productId);
    return {
      success: true as const,
      warning: rpcResult.warning,
      images: 'images' in refreshed ? refreshed.images : [],
      expectedImages:
        'expectedImages' in refreshed
          ? refreshed.expectedImages
          : rpcResult.expectedSnapshot || [],
    };
  } catch (e: unknown) {
    if (
      e &&
      typeof e === 'object' &&
      'digest' in e &&
      typeof e.digest === 'string' &&
      e.digest.startsWith('NEXT_REDIRECT')
    ) {
      throw e;
    }
    console.error('Error attaching product images:', e);
    return { error: 'An unexpected error occurred while attaching product images.' };
  }
}

export async function reconcileCreatedProductAction({
  creationRequestId,
  name,
  baseSlug,
  productType = 'simple',
  categoryId = null,
  brand = null,
  material = null,
  price = null,
  variantCount = 1,
  excludedProductIds = [],
  attemptStartedAtIso,
}: {
  creationRequestId?: string;
  name: string;
  baseSlug: string;
  productType?: 'simple' | 'variable';
  categoryId?: string | null;
  brand?: string | null;
  material?: string | null;
  price?: number | null;
  variantCount?: number;
  excludedProductIds?: string[];
  attemptStartedAtIso?: string;
}) {
  try {
    const adminUser = await requireAdminUser();
    const trimmedName = name.trim();
    const trimmedSlug = baseSlug.trim();
    if (!trimmedName || !trimmedSlug) {
      return { error: 'Product name and slug are required to verify saved product state.' };
    }

    const supabase = await createClient();
    const ledger = getCreationAttemptLedger();
    const normalizedRequestId =
      creationRequestId && RFC4122_UUID_REGEX.test(creationRequestId.trim())
        ? creationRequestId.trim().toLowerCase()
        : null;
    const ledgerKey = normalizedRequestId ? `${adminUser.id}:${normalizedRequestId}` : null;
    const ledgerRecord = ledgerKey ? ledger.get(ledgerKey) ?? null : null;

    const fingerprint: CreationAttemptFingerprint = {
      name: trimmedName,
      baseSlug: trimmedSlug,
      productType,
      categoryId,
      brand,
      material,
      price,
      variantCount,
    };

    const parsedStartedAtMs = attemptStartedAtIso ? Date.parse(attemptStartedAtIso) : NaN;
    const attemptStartedAtMs = Number.isFinite(parsedStartedAtMs) ? parsedStartedAtMs : null;

    if (ledgerRecord?.status === 'in_flight' || ledgerRecord?.status === 'failed') {
      const immediate = resolveCreationReconciliation({
        ledgerRecord,
        candidates: [],
        fingerprint,
        excludedIds: excludedProductIds,
        attemptStartedAtMs,
      });
      if (immediate.status === 'in_flight') {
        return { status: 'in_flight' as const, message: immediate.message };
      }
      if (immediate.status === 'definitely_not_created') {
        return {
          status: 'definitely_not_created' as const,
          error: immediate.error,
          message: immediate.message,
        };
      }
    }

    if (ledgerRecord?.status === 'completed') {
      const { data: persistedRow, error: persistedErr } = await supabase
        .from('products')
        .select('id, slug, product_type')
        .eq('id', ledgerRecord.productId)
        .maybeSingle();

      if (persistedErr) {
        return { error: 'Could not load the confirmed product record from the database.' };
      }

      if (persistedRow) {
        const [hydrated, imgRes] = await Promise.all([
          hydratePersistedProductSummary(supabase, persistedRow.id, persistedRow.slug),
          getProductImages(persistedRow.id),
        ]);

        return {
          status: 'found' as const,
          productId: persistedRow.id,
          slug: hydrated.slug,
          sku: hydrated.sku,
          variantId: hydrated.variantId,
          productType: persistedRow.product_type,
          variants: hydrated.variants,
          images: 'images' in imgRes ? imgRes.images : [],
          expectedImages: 'expectedImages' in imgRes ? imgRes.expectedImages : [],
        };
      }
    }

    const cutoffMs = attemptStartedAtMs
      ? Math.max(attemptStartedAtMs - 5000, Date.now() - 15 * 60 * 1000)
      : Date.now() - 15 * 60 * 1000;
    const cutoffIso = new Date(cutoffMs).toISOString();

    const { data: rawCandidates, error } = await supabase
      .from('products')
      .select('id, name, slug, product_type, category_id, brand, material, price, created_at, product_variants(id)')
      .eq('name', trimmedName)
      .ilike('slug', `${trimmedSlug}%`)
      .gte('created_at', cutoffIso)
      .order('created_at', { ascending: false })
      .limit(10);

    if (error) {
      return { error: 'Could not query existing products for reconciliation.' };
    }

    const candidates: ProductReconciliationCandidate[] = (rawCandidates || []).map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      productType: row.product_type === 'variable' ? 'variable' : 'simple',
      categoryId: row.category_id ?? null,
      brand: row.brand ?? null,
      material: row.material ?? null,
      price: row.price !== null && row.price !== undefined ? Number(row.price) : null,
      variantCount: Array.isArray(row.product_variants) ? row.product_variants.length : 0,
      createdAtMs: row.created_at ? Date.parse(row.created_at) : null,
    }));

    const resolution = resolveCreationReconciliation({
      ledgerRecord,
      candidates,
      fingerprint,
      excludedIds: excludedProductIds,
      attemptStartedAtMs,
    });

    if (resolution.status === 'in_flight') {
      return { status: 'in_flight' as const, message: resolution.message };
    }

    if (resolution.status === 'definitely_not_created') {
      return {
        status: 'definitely_not_created' as const,
        error: resolution.error,
        message: resolution.message,
      };
    }

    if (resolution.status === 'found') {
      const matchedRow = (rawCandidates || []).find((r) => r.id === resolution.productId);
      const [hydrated, imgRes] = await Promise.all([
        hydratePersistedProductSummary(supabase, resolution.productId, matchedRow?.slug || trimmedSlug),
        getProductImages(resolution.productId),
      ]);

      return {
        status: 'found' as const,
        productId: resolution.productId,
        slug: hydrated.slug,
        sku: hydrated.sku,
        variantId: hydrated.variantId,
        productType: matchedRow?.product_type || productType,
        variants: hydrated.variants,
        images: 'images' in imgRes ? imgRes.images : [],
        expectedImages: 'expectedImages' in imgRes ? imgRes.expectedImages : [],
      };
    }

    return {
      status: 'uncertain' as const,
      reason: resolution.reason,
      message: resolution.message,
    };
  } catch (e: unknown) {
    if (
      e &&
      typeof e === 'object' &&
      'digest' in e &&
      typeof e.digest === 'string' &&
      e.digest.startsWith('NEXT_REDIRECT')
    ) {
      throw e;
    }
    console.error('Error reconciling created product:', e);
    return { error: 'An unexpected error occurred while checking whether the product was saved.' };
  }
}

export async function saveProduct(formData: FormData) {
  let creationAttemptKey: string | null = null;
  let creationAttemptStartedAtMs = Date.now();
  let creationAttemptPreExistingIds: string[] = [];
  let ledgerMarkedActiveByThisCall = false;

  const markCreationAttemptFailed = (errorMsg: string) => {
    if (!creationAttemptKey || !ledgerMarkedActiveByThisCall) return;
    getCreationAttemptLedger().set(creationAttemptKey, {
      status: 'failed',
      startedAtMs: creationAttemptStartedAtMs,
      completedAtMs: Date.now(),
      error: errorMsg,
    });
    ledgerMarkedActiveByThisCall = false;
  };

  try {
    const adminUser = await requireAdminUser(); // 1. Secure check
    const supabase = await createClient();

    const id = formData.get('id') as string;
    const creationRequestIdRaw = ((formData.get('creationRequestId') as string | null) || '').trim();
    if (!id && RFC4122_UUID_REGEX.test(creationRequestIdRaw)) {
      creationAttemptKey = `${adminUser.id}:${creationRequestIdRaw.toLowerCase()}`;
      const existingAttempt = getCreationAttemptLedger().get(creationAttemptKey);
      if (existingAttempt?.status === 'in_flight') {
        return {
          error:
            'An earlier creation request for this product is still processing on the server. Click Verify Saved Product to confirm before submitting again.',
          isAmbiguousCreate: true,
        };
      }
      if (existingAttempt?.status === 'completed') {
        const hydratedExisting = await hydratePersistedProductSummary(
          supabase,
          existingAttempt.productId,
          existingAttempt.slug
        );
        return {
          success: true,
          productId: existingAttempt.productId,
          variantId: hydratedExisting.variantId,
          slug: hydratedExisting.slug,
          sku: hydratedExisting.sku,
          variants: hydratedExisting.variants,
        };
      }
    }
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

    const skipImageSync = formData.get('skipImageSync') === 'true';
    const deletedImagesStr = formData.get('deletedImages') as string;
    const imageOrdersStr = formData.get('imageOrders') as string;
    const expectedImagesStr = formData.get('expectedImages') as string;

    let parsedDeletedImages: unknown = [];
    let parsedImageOrders: unknown = [];
    let parsedExpectedImages: unknown = [];
    try {
      parsedDeletedImages = deletedImagesStr ? JSON.parse(deletedImagesStr) : [];
      parsedImageOrders = imageOrdersStr ? JSON.parse(imageOrdersStr) : [];
      parsedExpectedImages = expectedImagesStr ? JSON.parse(expectedImagesStr) : [];
    } catch {
      return { error: 'Invalid image metadata format.' };
    }

    const legacyInlineFiles = formData
      .getAll('images')
      .filter((f): f is File => f instanceof File && f.size > 0);
    if (legacyInlineFiles.length > 0) {
      return {
        error: 'Images must be uploaded individually before saving the product.',
      };
    }

    const imageValidation = skipImageSync
      ? null
      : validateProductImageOrdersInput({
          imageOrders: parsedImageOrders,
          deletedImages: parsedDeletedImages,
          expectedImages: parsedExpectedImages,
          productId: id || undefined,
          hasExistingProduct: Boolean(id),
          maxImages: MAX_PRODUCT_IMAGES,
        });
    if (imageValidation && !imageValidation.valid) {
      return { error: imageValidation.error };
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
    let persistedSlug = slug || '';

    if (id && is_active) {
      const { data: existingProduct, error: existingProductError } = await supabase
        .from('products')
        .select('archived_at')
        .eq('id', id)
        .single();
      if (existingProductError) {
        return { error: 'Failed to verify product archive status.' };
      }
      if (existingProduct?.archived_at) {
        return { error: 'Archived products cannot be activated. Please restore the product first.' };
      }
    }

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
        if (creationAttemptKey) {
          creationAttemptStartedAtMs = Date.now();
          const { data: preRows } = await supabase
            .from('products')
            .select('id')
            .eq('name', name.trim())
            .ilike('slug', `${baseSlug}%`);
          creationAttemptPreExistingIds = (preRows || []).map((r) => r.id);
          getCreationAttemptLedger().set(creationAttemptKey, {
            status: 'in_flight',
            startedAtMs: creationAttemptStartedAtMs,
            fingerprint: {
              name: name.trim(),
              baseSlug,
              productType: 'variable',
              categoryId: category_id,
              brand,
              material,
              price: null,
              variantCount: parsedVariants.length,
            },
            preExistingIds: creationAttemptPreExistingIds,
          });
          ledgerMarkedActiveByThisCall = true;
        }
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
              markCreationAttemptFailed(varError.message);
              return { error: varError.message };
            }
          } else {
            productId = data.product_id;
            persistedSlug = currentSlug;
            inserted = true;
            if (creationAttemptKey && ledgerMarkedActiveByThisCall) {
              getCreationAttemptLedger().set(creationAttemptKey, {
                status: 'completed',
                startedAtMs: creationAttemptStartedAtMs,
                completedAtMs: Date.now(),
                productId,
                slug: persistedSlug,
              });
              ledgerMarkedActiveByThisCall = false;
            }
          }
        }
        if (!inserted) {
          markCreationAttemptFailed('Could not generate a unique slug after maximum attempts.');
          return { error: 'Could not generate a unique slug after maximum attempts.' };
        }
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

        if (creationAttemptKey) {
          creationAttemptStartedAtMs = Date.now();
          const { data: preRows } = await supabase
            .from('products')
            .select('id')
            .eq('name', name.trim())
            .ilike('slug', `${baseSlug}%`);
          creationAttemptPreExistingIds = (preRows || []).map((r) => r.id);
          getCreationAttemptLedger().set(creationAttemptKey, {
            status: 'in_flight',
            startedAtMs: creationAttemptStartedAtMs,
            fingerprint: {
              name: name.trim(),
              baseSlug,
              productType: 'simple',
              categoryId: category_id,
              brand,
              material,
              price,
              variantCount: 1,
            },
            preExistingIds: creationAttemptPreExistingIds,
          });
          ledgerMarkedActiveByThisCall = true;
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
              const skuErr = 'SKU generation is not configured. Please ensure database migration 0004 is applied.';
              markCreationAttemptFailed(skuErr);
              return { error: skuErr };
            } else {
              markCreationAttemptFailed(error.message);
              return { error: error.message };
            }
          } else {
            productId = data.product_id;
            finalVariantId = data.variant_id;
            persistedSlug = currentSlug;
            inserted = true;
            if (creationAttemptKey && ledgerMarkedActiveByThisCall) {
              getCreationAttemptLedger().set(creationAttemptKey, {
                status: 'completed',
                startedAtMs: creationAttemptStartedAtMs,
                completedAtMs: Date.now(),
                productId,
                slug: persistedSlug,
              });
              ledgerMarkedActiveByThisCall = false;
            }
          }
        }
        if (!inserted) {
          markCreationAttemptFailed('Could not generate a unique slug after maximum attempts.');
          return { error: 'Could not generate a unique slug after maximum attempts.' };
        }
      }
    }

    const hydrated = await hydratePersistedProductSummary(
      supabase,
      productId,
      persistedSlug,
      finalVariantId
    );

    if (skipImageSync || !imageValidation || !imageValidation.valid) {
      revalidateProductCatalogPaths(hydrated.slug, oldSlug);
      return {
        success: true,
        productId,
        variantId: hydrated.variantId,
        slug: hydrated.slug,
        sku: hydrated.sku,
        variants: hydrated.variants,
      };
    }

    const rpcResult = await replaceProductImagesViaRpc({
      supabase: supabase as unknown as ProductImageRpcClient,
      productId,
      altText: name,
      orders: imageValidation.orders,
      expectedSnapshot: imageValidation.expectedSnapshot,
      deletedIds: imageValidation.deletedIds,
      maxImages: MAX_PRODUCT_IMAGES,
    });

    revalidateProductCatalogPaths(hydrated.slug, oldSlug);

    if (!rpcResult.success) {
      return {
        error: rpcResult.error || 'Product saved, but saving image changes failed.',
        isStaleEdit: rpcResult.isStaleEdit,
        productId,
        variantId: hydrated.variantId,
        slug: hydrated.slug,
        sku: hydrated.sku,
        variants: hydrated.variants,
      };
    }

    return {
      success: true,
      warning: rpcResult.warning,
      productId,
      variantId: hydrated.variantId,
      slug: hydrated.slug,
      sku: hydrated.sku,
      variants: hydrated.variants,
      expectedImages: rpcResult.expectedSnapshot,
    };
  } catch (e: unknown) {
    if (e && typeof e === 'object' && 'digest' in e && typeof e.digest === 'string' && e.digest.startsWith('NEXT_REDIRECT')) {
      throw e;
    }
    if (creationAttemptKey && ledgerMarkedActiveByThisCall) {
      getCreationAttemptLedger().set(creationAttemptKey, {
        status: 'uncertain',
        startedAtMs: creationAttemptStartedAtMs,
        completedAtMs: Date.now(),
        preExistingIds: creationAttemptPreExistingIds,
      });
      ledgerMarkedActiveByThisCall = false;
    }
    console.error('Error saving product:', e);
    return {
      error: 'An unexpected error occurred while saving.',
      isAmbiguousCreate: Boolean(creationAttemptKey),
    };
  }
}

export async function archiveProductAction(productId: string) {
  try {
    await requireAdminUser();
    if (!productId || typeof productId !== 'string') {
      return { error: 'Product ID is required.' };
    }

    const supabase = await createClient();
    const { data: productRow } = await supabase
      .from('products')
      .select('slug')
      .eq('id', productId)
      .maybeSingle();

    const { data, error } = await supabase.rpc('archive_product', {
      p_product_id: productId,
    });

    if (error) {
      return { error: error.message };
    }

    revalidateProductCatalogPaths(productRow?.slug);
    return { success: true, archivedAt: data?.archived_at ?? null };
  } catch (e: unknown) {
    if (e && typeof e === 'object' && 'digest' in e && typeof e.digest === 'string' && e.digest.startsWith('NEXT_REDIRECT')) {
      throw e;
    }
    console.error('Error archiving product:', e);
    return { error: 'An unexpected error occurred while archiving the product.' };
  }
}

export async function restoreProductAction(productId: string) {
  try {
    await requireAdminUser();
    if (!productId || typeof productId !== 'string') {
      return { error: 'Product ID is required.' };
    }

    const supabase = await createClient();
    const { data: productRow } = await supabase
      .from('products')
      .select('slug')
      .eq('id', productId)
      .maybeSingle();

    const { error } = await supabase.rpc('restore_product', {
      p_product_id: productId,
    });

    if (error) {
      return { error: error.message };
    }

    revalidateProductCatalogPaths(productRow?.slug);
    return { success: true };
  } catch (e: unknown) {
    if (e && typeof e === 'object' && 'digest' in e && typeof e.digest === 'string' && e.digest.startsWith('NEXT_REDIRECT')) {
      throw e;
    }
    console.error('Error restoring product:', e);
    return { error: 'An unexpected error occurred while restoring the product.' };
  }
}

export async function permanentlyDeleteProductAction(productId: string) {
  try {
    await requireAdminUser();
    if (!productId || typeof productId !== 'string') {
      return { error: 'Product ID is required.' };
    }

    const supabase = await createClient();
    const { data: productRow } = await supabase
      .from('products')
      .select('slug')
      .eq('id', productId)
      .maybeSingle();

    const { data, error } = await supabase.rpc('delete_product_permanently', {
      p_product_id: productId,
    });

    if (error) {
      return { error: error.message };
    }

    const rawOrphanPaths: unknown[] = Array.isArray(data?.orphan_image_paths)
      ? data.orphan_image_paths
      : [];

    const { imageCleanupSuccess, warning } = await cleanupOrphanProductImages({
      supabase: supabase as unknown as ProductImageCleanupClient,
      productId,
      candidatePaths: rawOrphanPaths,
      concurrentAttachmentSafetyEstablished: false,
    });

    revalidateProductCatalogPaths(productRow?.slug);
    return {
      success: true,
      imageCleanupSuccess,
      warning,
    };
  } catch (e: unknown) {
    if (e && typeof e === 'object' && 'digest' in e && typeof e.digest === 'string' && e.digest.startsWith('NEXT_REDIRECT')) {
      throw e;
    }
    console.error('Error permanently deleting product:', e);
    return { error: 'An unexpected error occurred while permanently deleting the product.' };
  }
}
