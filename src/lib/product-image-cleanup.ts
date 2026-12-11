import type { ExpectedProductImageSnapshotEntry } from './product-images';

const RFC4122_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CANONICAL_PRODUCT_IMAGE_FILENAME_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$/;

export const PRODUCT_IMAGES_BUCKET = 'product-images';

const DISALLOWED_BUCKET_PREFIXES = new Set([
  'category-images',
  'product-images',
  'storage',
  'object',
  'public',
  'sign',
  'buckets',
  'avatars',
]);

export function isValidProductImageBucketPath(rawPath: unknown): rawPath is string {
  if (typeof rawPath !== 'string') return false;
  if (rawPath.length === 0 || rawPath.trim() !== rawPath) return false;
  if (/[\0-\x1f\x7f\\?#]/.test(rawPath)) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawPath) || rawPath.startsWith('//')) return false;
  if (rawPath.startsWith('/') || rawPath.endsWith('/')) return false;

  const segments = rawPath.split('/');
  if (segments.some((s) => s.length === 0 || s === '.' || s === '..' || !/^[a-zA-Z0-9._-]+$/.test(s))) {
    return false;
  }

  if (DISALLOWED_BUCKET_PREFIXES.has(segments[0].toLowerCase())) {
    return false;
  }

  return true;
}

export function isProductOwnedImagePath(rawPath: unknown, productId: string): rawPath is string {
  if (!isValidProductImageBucketPath(rawPath)) return false;
  if (!productId || typeof productId !== 'string') return false;
  return rawPath.startsWith(`${productId}/`);
}

export function isCanonicalProductImagePath(rawPath: unknown, productId: string): rawPath is string {
  if (!isValidProductImageBucketPath(rawPath)) return false;
  if (!productId || !RFC4122_UUID_REGEX.test(productId)) return false;
  const segments = rawPath.split('/');
  if (segments.length !== 2) return false;
  if (segments[0] !== productId.toLowerCase()) return false;
  return CANONICAL_PRODUCT_IMAGE_FILENAME_REGEX.test(segments[1]);
}

export interface ProductImageCleanupClient {
  from: (table: 'product_images') => {
    select: (columns: 'url') => {
      in: (column: 'url', values: string[]) => PromiseLike<{
        data: Array<{ url: string }> | null;
        error: { message: string } | null;
      }>;
    };
  };
  storage: {
    from: (bucket: string) => {
      remove: (paths: string[]) => PromiseLike<{
        error: { message: string } | null;
      }>;
    };
  };
}

export interface ProductImageCleanupResult {
  imageCleanupSuccess: boolean;
  warning?: string;
}

export async function cleanupOrphanProductImages({
  supabase,
  productId,
  candidatePaths,
  concurrentAttachmentSafetyEstablished = false,
}: {
  supabase: ProductImageCleanupClient;
  productId: string;
  candidatePaths: unknown[];
  concurrentAttachmentSafetyEstablished?: boolean;
}): Promise<ProductImageCleanupResult> {
  const validPathSet = new Set<string>();
  const invalidPaths: string[] = [];
  const unownedPaths: string[] = [];

  for (const raw of candidatePaths) {
    if (!isValidProductImageBucketPath(raw)) {
      if (typeof raw === 'string' && raw.trim().length > 0) {
        invalidPaths.push(raw);
      }
      continue;
    }

    if (!isProductOwnedImagePath(raw, productId)) {
      unownedPaths.push(raw);
      continue;
    }

    validPathSet.add(raw);
  }

  const validPaths = Array.from(validPathSet);

  if (validPaths.length === 0) {
    if (invalidPaths.length > 0) {
      console.error('Skipped storage cleanup for invalid or cross-bucket product image paths:', {
        productId,
        invalidCount: invalidPaths.length,
      });
      return {
        imageCleanupSuccess: false,
        warning:
          'Database changes succeeded, but one or more image paths did not belong to the product-images bucket and were retained.',
      };
    }
    if (unownedPaths.length > 0) {
      console.warn('Skipped storage cleanup for image paths without verified product ownership:', {
        productId,
        unownedCount: unownedPaths.length,
      });
      return {
        imageCleanupSuccess: false,
        warning:
          'Database changes succeeded, but one or more image files were retained in storage because exclusive product ownership could not be verified.',
      };
    }
    return { imageCleanupSuccess: true };
  }

  // Conservative rule: a matching product prefix, immutable filename, and immediate DB check
  // do not independently guarantee concurrency-safe deletion across DB and Storage HTTP boundaries.
  if (!concurrentAttachmentSafetyEstablished) {
    console.warn('Retaining candidate orphan Storage objects conservatively:', {
      productId,
      retainedCount: validPaths.length + unownedPaths.length + invalidPaths.length,
    });
    return {
      imageCleanupSuccess: false,
      warning:
        'Database changes succeeded, but unused image file(s) were retained in storage because concurrent attachment safety could not be guaranteed.',
    };
  }

  // Recheck remaining DB references immediately before Storage removal
  const { data: remainingRefs, error: refCheckError } = await supabase
    .from('product_images')
    .select('url')
    .in('url', validPaths);

  if (refCheckError || !Array.isArray(remainingRefs)) {
    console.error('Skipped storage cleanup because remaining image reference check failed:', {
      productId,
      pathCount: validPaths.length,
      message: refCheckError?.message || 'Unexpected reference check response',
    });
    return {
      imageCleanupSuccess: false,
      warning:
        'Product changes were saved in the database, but concurrent image reference safety could not be verified. Images were retained in storage.',
    };
  }

  const referencedSet = new Set(
    remainingRefs.map((row) => (row && typeof row.url === 'string' ? row.url : '')).filter(Boolean)
  );
  const concurrentlyReferenced = validPaths.filter((p) => referencedSet.has(p));
  const safeToRemove = validPaths.filter((p) => !referencedSet.has(p));

  if (safeToRemove.length > 0) {
    const { error: storageError } = await supabase.storage
      .from(PRODUCT_IMAGES_BUCKET)
      .remove(safeToRemove);

    if (storageError) {
      console.error('Storage cleanup failed after database change:', {
        productId,
        orphanCount: safeToRemove.length,
        message: storageError.message,
      });
      return {
        imageCleanupSuccess: false,
        warning:
          'Product changes were saved in the database, but unused image cleanup in storage failed. Please check server logs.',
      };
    }
  }

  if (concurrentlyReferenced.length > 0 || invalidPaths.length > 0 || unownedPaths.length > 0) {
    console.warn('Retained one or more images during post-change storage cleanup:', {
      productId,
      concurrentlyReferencedCount: concurrentlyReferenced.length,
      invalidCount: invalidPaths.length,
      unownedCount: unownedPaths.length,
    });
    return {
      imageCleanupSuccess: false,
      warning:
        'Database changes succeeded, but some image files were retained in storage because they are still referenced, lack product ownership, or failed bucket path verification.',
    };
  }

  return { imageCleanupSuccess: true };
}

export interface ProductImageSyncOrderInput {
  isNew: boolean;
  id?: string;
  path?: string;
}

export function validateProductImageOrdersInput({
  imageOrders,
  deletedImages,
  expectedImages = [],
  productId,
  hasExistingProduct,
  maxImages = 10,
}: {
  imageOrders: unknown;
  deletedImages: unknown;
  expectedImages?: unknown;
  productId?: string | null;
  hasExistingProduct: boolean;
  maxImages?: number;
}):
  | {
      valid: true;
      orders: ProductImageSyncOrderInput[];
      deletedIds: string[];
      expectedSnapshot: ExpectedProductImageSnapshotEntry[];
    }
  | {
      valid: false;
      error: string;
    } {
  if (!Array.isArray(imageOrders)) {
    return { valid: false, error: 'Invalid image ordering payload.' };
  }
  if (!Array.isArray(deletedImages)) {
    return { valid: false, error: 'Invalid deleted images payload.' };
  }
  if (!Array.isArray(expectedImages)) {
    return { valid: false, error: 'Invalid expected image snapshot payload.' };
  }
  if (imageOrders.length > maxImages) {
    return { valid: false, error: `A product can have at most ${maxImages} images.` };
  }

  const expectedSnapshot: ExpectedProductImageSnapshotEntry[] = [];
  const seenExpectedIds = new Set<string>();
  for (const rawExp of expectedImages) {
    if (!rawExp || typeof rawExp !== 'object') {
      return { valid: false, error: 'Invalid entry in expected image snapshot.' };
    }
    const exp = rawExp as Record<string, unknown>;
    if (
      typeof exp.id !== 'string' ||
      !RFC4122_UUID_REGEX.test(exp.id) ||
      typeof exp.display_order !== 'number' ||
      !Number.isInteger(exp.display_order)
    ) {
      return { valid: false, error: 'Invalid expected image snapshot entry format.' };
    }
    if (seenExpectedIds.has(exp.id)) {
      return { valid: false, error: 'Duplicate image ID in expected image snapshot.' };
    }
    seenExpectedIds.add(exp.id);
    expectedSnapshot.push({ id: exp.id, display_order: exp.display_order });
  }

  const deletedSet = new Set<string>();
  for (const rawId of deletedImages) {
    if (typeof rawId !== 'string' || !RFC4122_UUID_REGEX.test(rawId)) {
      return { valid: false, error: 'Invalid image identifier in deleted image list.' };
    }
    if (!hasExistingProduct) {
      return { valid: false, error: 'Existing images cannot be deleted when creating a new product.' };
    }
    deletedSet.add(rawId);
  }

  const seenExistingIds = new Set<string>();
  const seenNewPaths = new Set<string>();
  const orders: ProductImageSyncOrderInput[] = [];

  for (const rawEntry of imageOrders) {
    if (!rawEntry || typeof rawEntry !== 'object') {
      return { valid: false, error: 'Invalid image entry in ordering list.' };
    }
    const entry = rawEntry as Record<string, unknown>;
    const isNew = Boolean(entry.isNew);

    if (isNew) {
      if (productId) {
        if (!isCanonicalProductImagePath(entry.path, productId)) {
          return {
            valid: false,
            error:
              'One or more newly uploaded images do not match this product canonical Storage path. Please retry uploading failed images.',
          };
        }
      } else if (!isValidProductImageBucketPath(entry.path)) {
        return {
          valid: false,
          error: 'One or more newly uploaded images have invalid Storage paths. Please retry uploading failed images.',
        };
      }
      if (seenNewPaths.has(entry.path)) {
        return { valid: false, error: 'Duplicate uploaded image path in selection.' };
      }
      seenNewPaths.add(entry.path);
      orders.push({ isNew: true, path: entry.path });
    } else {
      if (!hasExistingProduct) {
        return { valid: false, error: 'Existing image references are invalid for a new product.' };
      }
      if (typeof entry.id !== 'string' || entry.id.trim().length === 0) {
        return { valid: false, error: 'Missing existing image identifier.' };
      }
      if (deletedSet.has(entry.id)) {
        return { valid: false, error: 'An image cannot be both kept and deleted in the same save.' };
      }
      if (seenExistingIds.has(entry.id)) {
        return { valid: false, error: 'Duplicate existing image identifier in ordering list.' };
      }
      seenExistingIds.add(entry.id);
      orders.push({ isNew: false, id: entry.id });
    }
  }

  return {
    valid: true,
    orders,
    deletedIds: Array.from(deletedSet),
    expectedSnapshot,
  };
}

export interface ReplaceProductImagesRpcResultRow {
  id: string;
  url: string;
  display_order: number;
}

export interface ProductImageRpcClient {
  rpc: (
    fn: 'replace_product_images',
    args: {
      p_product_id: string;
      p_alt_text: string;
      p_desired_images: Array<{ is_new: boolean; id?: string; url?: string }>;
      p_expected_images: ExpectedProductImageSnapshotEntry[];
      p_deleted_ids: string[];
    }
  ) => PromiseLike<{
    data: {
      success?: boolean;
      product_id?: string;
      images?: ReplaceProductImagesRpcResultRow[];
      candidate_orphan_paths?: string[];
    } | null;
    error: { message: string } | null;
  }>;
  from: ProductImageCleanupClient['from'];
  storage: ProductImageCleanupClient['storage'];
}

export async function replaceProductImagesViaRpc({
  supabase,
  productId,
  altText,
  orders,
  expectedSnapshot,
  deletedIds,
  maxImages = 10,
}: {
  supabase: ProductImageRpcClient;
  productId: string;
  altText: string;
  orders: ProductImageSyncOrderInput[];
  expectedSnapshot: ExpectedProductImageSnapshotEntry[];
  deletedIds: string[];
  maxImages?: number;
}): Promise<{
  success: boolean;
  error?: string;
  isStaleEdit?: boolean;
  warning?: string;
  images?: ReplaceProductImagesRpcResultRow[];
  expectedSnapshot?: ExpectedProductImageSnapshotEntry[];
}> {
  if (orders.length > maxImages) {
    return { success: false, error: `A product can have at most ${maxImages} images.` };
  }

  const desiredPayload = orders.map((entry) =>
    entry.isNew
      ? { is_new: true, url: entry.path }
      : { is_new: false, id: entry.id }
  );

  const { data, error } = await supabase.rpc('replace_product_images', {
    p_product_id: productId,
    p_alt_text: altText,
    p_desired_images: desiredPayload,
    p_expected_images: expectedSnapshot,
    p_deleted_ids: deletedIds,
  });

  if (error || !data?.success) {
    const message = error?.message || 'Failed to save product images.';
    const isStaleEdit = /stale image edit|modified concurrently/i.test(message);
    return {
      success: false,
      isStaleEdit,
      error: message,
    };
  }

  const committedImages = Array.isArray(data.images) ? data.images : [];
  const nextExpectedSnapshot: ExpectedProductImageSnapshotEntry[] = committedImages.map(
    (row, idx) => ({
      id: row.id,
      display_order: typeof row.display_order === 'number' ? row.display_order : idx,
    })
  );

  const candidateOrphans = Array.isArray(data.candidate_orphan_paths)
    ? data.candidate_orphan_paths
    : [];

  let warning: string | undefined;
  if (candidateOrphans.length > 0) {
    const cleanup = await cleanupOrphanProductImages({
      supabase,
      productId,
      candidatePaths: candidateOrphans,
      concurrentAttachmentSafetyEstablished: false,
    });
    if (cleanup.warning) {
      warning = cleanup.warning;
    }
  }

  return {
    success: true,
    warning,
    images: committedImages,
    expectedSnapshot: nextExpectedSnapshot,
  };
}

