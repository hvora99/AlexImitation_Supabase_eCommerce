export const MAX_PRODUCT_IMAGES = 10;
export const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_CONCURRENT_IMAGE_UPLOADS = 2;

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];
export type DetectedImageFormat = 'jpeg' | 'png' | 'webp';
export type CanonicalImageExtension = 'jpg' | 'png' | 'webp';

export const IMAGE_FORMAT_INFO: Record<
  DetectedImageFormat,
  { mime: AllowedImageMimeType; ext: CanonicalImageExtension; label: string }
> = {
  jpeg: { mime: 'image/jpeg', ext: 'jpg', label: 'JPEG' },
  png: { mime: 'image/png', ext: 'png', label: 'PNG' },
  webp: { mime: 'image/webp', ext: 'webp', label: 'WebP' },
};

const ACCEPTED_REPORTED_MIME_SET = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const DISALLOWED_SCOPE_PREFIXES = new Set([
  'category-images',
  'product-images',
  'storage',
  'object',
  'public',
  'sign',
  'buckets',
  'avatars',
]);

export const RFC4122_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const CANONICAL_PRODUCT_IMAGE_FILENAME_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$/;

export function detectImageFormatFromBytes(bytes: Uint8Array): DetectedImageFormat | null {
  if (!bytes || bytes.length < 3) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }

  return null;
}

export type ImageBinaryValidationResult =
  | {
      valid: true;
      format: DetectedImageFormat;
      mimeType: AllowedImageMimeType;
      extension: CanonicalImageExtension;
    }
  | {
      valid: false;
      error: string;
    };

export function validateImageBinary({
  name,
  size,
  reportedMimeType,
  headerBytes,
}: {
  name: string;
  size: number;
  reportedMimeType?: string | null;
  headerBytes: Uint8Array;
}): ImageBinaryValidationResult {
  const safeName = name || 'Selected file';

  if (!Number.isFinite(size) || size <= 0) {
    return { valid: false, error: `"${safeName}" is empty and cannot be uploaded.` };
  }

  if (size > MAX_PRODUCT_IMAGE_BYTES) {
    return { valid: false, error: `"${safeName}" exceeds the 5 MiB per-image size limit.` };
  }

  const normalizedMime = typeof reportedMimeType === 'string' ? reportedMimeType.trim().toLowerCase() : '';
  if (normalizedMime && !ACCEPTED_REPORTED_MIME_SET.has(normalizedMime)) {
    return {
      valid: false,
      error: `"${safeName}" has unsupported file type (${normalizedMime}). Only JPEG, PNG, and WebP are allowed.`,
    };
  }

  const detected = detectImageFormatFromBytes(headerBytes);
  if (!detected) {
    return {
      valid: false,
      error: `"${safeName}" does not match a valid JPEG, PNG, or WebP image signature.`,
    };
  }

  const info = IMAGE_FORMAT_INFO[detected];
  if (
    normalizedMime &&
    normalizedMime !== info.mime &&
    !(detected === 'jpeg' && normalizedMime === 'image/jpg')
  ) {
    return {
      valid: false,
      error: `"${safeName}" file contents (${info.label}) do not match its declared type (${normalizedMime}).`,
    };
  }

  return {
    valid: true,
    format: detected,
    mimeType: info.mime,
    extension: info.ext,
  };
}

export function createFileSelectionKey(file: {
  name: string;
  size: number;
  lastModified?: number;
}): string {
  return `${file.name}::${file.size}::${file.lastModified ?? 0}`;
}

export async function computeContentHashHex(bytes: Uint8Array): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return undefined;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface ImageSelectionCandidate<T> {
  name: string;
  size: number;
  lastModified?: number;
  reportedMimeType?: string | null;
  headerBytes: Uint8Array;
  contentHash?: string;
  payload: T;
}

export interface AcceptedImageSelection<T> {
  payload: T;
  name: string;
  size: number;
  format: DetectedImageFormat;
  mimeType: AllowedImageMimeType;
  extension: CanonicalImageExtension;
  selectionKey: string;
  contentHash?: string;
}

export function validateAndPartitionImageSelections<T>({
  existingCount,
  existingSelectionKeys = [],
  existingContentHashes = [],
  candidates,
  maxImages = MAX_PRODUCT_IMAGES,
}: {
  existingCount: number;
  existingSelectionKeys?: Iterable<string>;
  existingContentHashes?: Iterable<string>;
  candidates: ImageSelectionCandidate<T>[];
  maxImages?: number;
}): {
  accepted: AcceptedImageSelection<T>[];
  errors: string[];
} {
  const seenKeys = new Set(existingSelectionKeys);
  const seenHashes = new Set(Array.from(existingContentHashes).filter(Boolean));
  const accepted: AcceptedImageSelection<T>[] = [];
  const errors: string[] = [];

  for (const candidate of candidates) {
    const validation = validateImageBinary({
      name: candidate.name,
      size: candidate.size,
      reportedMimeType: candidate.reportedMimeType,
      headerBytes: candidate.headerBytes,
    });

    if (!validation.valid) {
      errors.push(validation.error);
      continue;
    }

    const selectionKey = createFileSelectionKey({
      name: candidate.name,
      size: candidate.size,
      lastModified: candidate.lastModified,
    });
    const hash = candidate.contentHash?.trim() || undefined;

    if (seenKeys.has(selectionKey) || (hash && seenHashes.has(hash))) {
      errors.push(`"${candidate.name}" was skipped because it is already selected.`);
      continue;
    }

    if (existingCount + accepted.length >= maxImages) {
      errors.push(
        `"${candidate.name}" was skipped because each product can have at most ${maxImages} images.`
      );
      continue;
    }

    seenKeys.add(selectionKey);
    if (hash) seenHashes.add(hash);

    accepted.push({
      payload: candidate.payload,
      name: candidate.name,
      size: candidate.size,
      format: validation.format,
      mimeType: validation.mimeType,
      extension: validation.extension,
      selectionKey,
      contentHash: hash,
    });
  }

  return { accepted, errors };
}

export function isValidUploadScopeId(scopeId: string): boolean {
  if (!scopeId || DISALLOWED_SCOPE_PREFIXES.has(scopeId.toLowerCase())) return false;
  return RFC4122_UUID_REGEX.test(scopeId);
}

export function buildImmutableProductImagePath({
  scopeId,
  extension,
  uuid,
}: {
  scopeId: string;
  extension: CanonicalImageExtension;
  uuid: string;
}): string {
  if (!isValidUploadScopeId(scopeId)) {
    throw new Error('Invalid product identifier for upload path.');
  }
  if (!uuid || !RFC4122_UUID_REGEX.test(uuid)) {
    throw new Error('Invalid canonical object UUID.');
  }
  return `${scopeId.toLowerCase()}/${uuid.toLowerCase()}.${extension}`;
}

export function setPrimaryManagedImage<T>(items: T[], index: number): T[] {
  if (index <= 0 || index >= items.length) return items;
  return [items[index], ...items.slice(0, index), ...items.slice(index + 1)];
}

export function moveManagedImage<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length ||
    fromIndex === toIndex
  ) {
    return items;
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function removeManagedImage<T>(
  items: T[],
  index: number
): { items: T[]; removed: T | null } {
  if (index < 0 || index >= items.length) {
    return { items, removed: null };
  }
  const next = [...items];
  const [removed] = next.splice(index, 1);
  return { items: next, removed };
}

export interface ProductImageOrderEntry {
  isNew: boolean;
  id?: string;
  path?: string;
  displayOrder: number;
}

export interface ExpectedProductImageSnapshotEntry {
  id: string;
  display_order: number;
}

export interface PersistedProductImageRecord {
  id: string;
  path: string;
  signedUrl: string;
  displayOrder: number;
}

export function buildImageOrderPayload(
  items: Array<{ isExisting: boolean; id?: string; path?: string }>
): ProductImageOrderEntry[] {
  return items.map((item, displayOrder) => ({
    isNew: !item.isExisting,
    id: item.isExisting ? item.id : undefined,
    path: !item.isExisting ? item.path : undefined,
    displayOrder,
  }));
}

export type ImageUploadStatus = 'existing' | 'pending' | 'uploading' | 'uploaded' | 'failed';

export interface ReconcilableImageItem {
  clientId: string;
  isExisting: boolean;
  id?: string;
  path?: string;
  preview: string;
  fileName: string;
  uploadStatus: ImageUploadStatus;
  errorMessage?: string;
}

export function reconcileImagesWithPersistedState<T extends ReconcilableImageItem>({
  desiredImages,
  deletedIds,
  persistedImages,
  fromPersistedRecord,
}: {
  desiredImages: T[];
  deletedIds: string[];
  persistedImages: PersistedProductImageRecord[];
  fromPersistedRecord: (record: PersistedProductImageRecord) => T;
}): {
  reconciledImages: T[];
  nextDeletedIds: string[];
  nextExpectedSnapshot: ExpectedProductImageSnapshotEntry[];
  unexpectedPersistedCount: number;
  concurrentChangesDetected: boolean;
  alreadyCommittedAllDesired: boolean;
} {
  const persistedSorted = [...persistedImages].sort(
    (a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id)
  );
  const persistedById = new Map(persistedSorted.map((row) => [row.id, row]));
  const persistedByPath = new Map(persistedSorted.map((row) => [row.path, row]));
  const deletedSet = new Set(deletedIds);
  const seenPersistedIds = new Set<string>();
  const reconciledImages: T[] = [];
  let concurrentChangesDetected = false;

  for (const item of desiredImages) {
    if (item.isExisting && item.id) {
      const matched = persistedById.get(item.id);
      if (matched) {
        seenPersistedIds.add(matched.id);
        reconciledImages.push({
          ...item,
          isExisting: true,
          id: matched.id,
          path: matched.path,
          preview: matched.signedUrl || item.preview,
          uploadStatus: 'existing',
          errorMessage: undefined,
        });
      } else if (!deletedSet.has(item.id)) {
        concurrentChangesDetected = true;
      }
    } else if (!item.isExisting && item.path) {
      const matched = persistedByPath.get(item.path);
      if (matched) {
        seenPersistedIds.add(matched.id);
        reconciledImages.push({
          ...item,
          isExisting: true,
          id: matched.id,
          path: matched.path,
          preview: matched.signedUrl || item.preview,
          uploadStatus: 'existing',
          errorMessage: undefined,
        });
      } else {
        reconciledImages.push(item);
      }
    } else {
      reconciledImages.push(item);
    }
  }

  let unexpectedPersistedCount = 0;
  for (const row of persistedSorted) {
    if (!seenPersistedIds.has(row.id) && !deletedSet.has(row.id)) {
      unexpectedPersistedCount++;
      concurrentChangesDetected = true;
      reconciledImages.push(fromPersistedRecord(row));
    }
  }

  const nextDeletedIds = deletedIds.filter((id) => persistedById.has(id));
  const nextExpectedSnapshot = persistedSorted.map((row, idx) => ({
    id: row.id,
    display_order: typeof row.displayOrder === 'number' ? row.displayOrder : idx,
  }));

  const hasAnyUnattached = reconciledImages.some((item) => !item.isExisting);
  const orderMatchesPersisted =
    !hasAnyUnattached &&
    reconciledImages.length === persistedSorted.length &&
    reconciledImages.every((item, idx) => item.id === persistedSorted[idx]?.id);

  const alreadyCommittedAllDesired =
    !concurrentChangesDetected &&
    unexpectedPersistedCount === 0 &&
    nextDeletedIds.length === 0 &&
    orderMatchesPersisted;

  return {
    reconciledImages,
    nextDeletedIds,
    nextExpectedSnapshot,
    unexpectedPersistedCount,
    concurrentChangesDetected,
    alreadyCommittedAllDesired,
  };
}

export async function runControlledImageUploads<
  T extends { clientId: string; isExisting: boolean; uploadStatus: ImageUploadStatus; path?: string }
>({
  items,
  maxConcurrency = MAX_CONCURRENT_IMAGE_UPLOADS,
  uploadItem,
  onItemStateChange,
}: {
  items: T[];
  maxConcurrency?: number;
  uploadItem: (item: T) => Promise<{ success: true; path: string } | { success?: false; error: string }>;
  onItemStateChange: (
    clientId: string,
    patch: { uploadStatus: ImageUploadStatus; path?: string; errorMessage?: string }
  ) => void;
}): Promise<{
  totalQueued: number;
  succeeded: number;
  failed: number;
  allSucceeded: boolean;
}> {
  const queue = items.filter(
    (item) => !item.isExisting && (item.uploadStatus === 'pending' || item.uploadStatus === 'failed')
  );

  if (queue.length === 0) {
    return { totalQueued: 0, succeeded: 0, failed: 0, allSucceeded: true };
  }

  const concurrency = Math.max(1, Math.min(maxConcurrency, MAX_CONCURRENT_IMAGE_UPLOADS));
  let cursor = 0;
  let succeeded = 0;
  let failed = 0;

  async function worker() {
    while (cursor < queue.length) {
      const current = queue[cursor++];
      onItemStateChange(current.clientId, {
        uploadStatus: 'uploading',
        errorMessage: undefined,
      });

      try {
        const result = await uploadItem(current);
        if ('success' in result && result.success && result.path) {
          succeeded++;
          onItemStateChange(current.clientId, {
            uploadStatus: 'uploaded',
            path: result.path,
            errorMessage: undefined,
          });
        } else {
          failed++;
          const msg = 'error' in result && result.error ? result.error : 'Image upload failed.';
          onItemStateChange(current.clientId, {
            uploadStatus: 'failed',
            errorMessage: msg,
          });
        }
      } catch (err) {
        failed++;
        onItemStateChange(current.clientId, {
          uploadStatus: 'failed',
          errorMessage: err instanceof Error ? err.message : 'Unexpected upload error.',
        });
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, () => worker());
  await Promise.all(workers);

  return {
    totalQueued: queue.length,
    succeeded,
    failed,
    allSucceeded: failed === 0,
  };
}

export interface ProductImageUploadStorageClient {
  from: (bucket: string) => {
    upload: (
      path: string,
      fileBody: Uint8Array,
      options: { contentType: string; upsert: boolean }
    ) => PromiseLike<{
      data: { path: string } | null;
      error: { message: string } | null;
    }>;
  };
}

export async function uploadSingleProductImage({
  storage,
  file,
  productId,
  uuid,
}: {
  storage: ProductImageUploadStorageClient;
  file: {
    name: string;
    size: number;
    type?: string | null;
    bytes: Uint8Array;
  };
  productId?: string | null;
  uuid?: string;
}): Promise<{ success: true; path: string } | { success?: false; error: string }> {
  const validation = validateImageBinary({
    name: file.name,
    size: file.size,
    reportedMimeType: file.type,
    headerBytes: file.bytes,
  });

  if (!validation.valid) {
    return { error: validation.error };
  }

  const trimmedProductId = typeof productId === 'string' ? productId.trim() : '';
  if (!trimmedProductId || !RFC4122_UUID_REGEX.test(trimmedProductId)) {
    return { error: 'A valid persisted product ID is required before uploading product images.' };
  }

  const objectUuid = uuid || globalThis.crypto.randomUUID();
  let path: string;
  try {
    path = buildImmutableProductImagePath({
      scopeId: trimmedProductId,
      extension: validation.extension,
      uuid: objectUuid,
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Invalid upload path parameters.' };
  }

  const { data, error } = await storage.from('product-images').upload(path, file.bytes, {
    contentType: validation.mimeType,
    upsert: false,
  });

  if (error || !data?.path) {
    return {
      error: `Failed to upload "${file.name}": ${error?.message || 'Storage upload failed.'}`,
    };
  }

  return { success: true, path: data.path };
}

export interface HydratedSavedProductState {
  productId: string;
  variantId: string;
  slug: string;
  sku: string;
  variants: Array<{
    id: string;
    sku: string;
    attributes: Record<string, string>;
    stock_quantity: number;
    is_default: boolean;
    is_active: boolean;
  }>;
}

export type SaveProductMetadataResult =
  | {
      success: true;
      productId: string;
      variantId: string;
      slug: string;
      sku: string;
      variants: HydratedSavedProductState['variants'];
    }
  | {
      success?: false;
      error: string;
      isAmbiguousCreate?: boolean;
    };

export type AttachProductImagesResult =
  | {
      success: true;
      warning?: string;
      images?: PersistedProductImageRecord[];
      expectedImages?: ExpectedProductImageSnapshotEntry[];
    }
  | {
      success?: false;
      error: string;
      isStaleEdit?: boolean;
    };

export async function orchestrateProductSaveAndImages<T extends ReconcilableImageItem>({
  existingProduct,
  isImageOnlyRetry,
  altText,
  oldSlug,
  images,
  deletedIds,
  expectedSnapshot,
  saveProductMetadata,
  uploadImage,
  onImageStateChange,
  attachImages,
  reloadPersistedImages,
  fromPersistedRecord,
}: {
  existingProduct: HydratedSavedProductState | null;
  isImageOnlyRetry: boolean;
  altText: string;
  oldSlug?: string | null;
  images: T[];
  deletedIds: string[];
  expectedSnapshot: ExpectedProductImageSnapshotEntry[];
  saveProductMetadata: () => Promise<SaveProductMetadataResult>;
  uploadImage: (
    item: T,
    productId: string
  ) => Promise<{ success: true; path: string } | { success?: false; error: string }>;
  onImageStateChange: (
    clientId: string,
    patch: { uploadStatus: ImageUploadStatus; path?: string; errorMessage?: string }
  ) => void;
  attachImages: (params: {
    productId: string;
    altText: string;
    imageOrders: ProductImageOrderEntry[];
    expectedImages: ExpectedProductImageSnapshotEntry[];
    deletedImages: string[];
    slug: string;
    oldSlug?: string | null;
  }) => Promise<AttachProductImagesResult>;
  reloadPersistedImages: (
    productId: string
  ) => Promise<{
    images?: PersistedProductImageRecord[];
    expectedImages?: ExpectedProductImageSnapshotEntry[];
    error?: string;
  }>;
  fromPersistedRecord: (record: PersistedProductImageRecord) => T;
}): Promise<
  | {
      outcome: 'saved';
      hydratedProduct: HydratedSavedProductState;
      images: T[];
      deletedIds: string[];
      expectedSnapshot: ExpectedProductImageSnapshotEntry[];
      warning?: string;
    }
  | {
      outcome: 'ambiguous_create';
      error: string;
    }
  | {
      outcome: 'metadata_error';
      error: string;
    }
  | {
      outcome: 'upload_failed_before_metadata';
      error: string;
      images: T[];
    }
  | {
      outcome: 'image_recovery';
      stage:
        | 'upload_failed'
        | 'attach_failed'
        | 'attach_ambiguous_reconciled'
        | 'attach_ambiguous_reload_failed';
      error: string;
      isStaleEdit?: boolean;
      concurrentChangesDetected?: boolean;
      hydratedProduct: HydratedSavedProductState;
      images: T[];
      deletedIds: string[];
      expectedSnapshot: ExpectedProductImageSnapshotEntry[];
    }
> {
  const runUploadsForProduct = async (
    sourceImages: T[],
    targetProductId: string
  ): Promise<{ allSucceeded: boolean; resolvedImages: T[] }> => {
    const resolvedMap = new Map(sourceImages.map((item) => [item.clientId, { ...item }]));
    const result = await runControlledImageUploads({
      items: sourceImages,
      maxConcurrency: MAX_CONCURRENT_IMAGE_UPLOADS,
      uploadItem: (item) => uploadImage(item, targetProductId),
      onItemStateChange: (clientId, patch) => {
        const existingResolved = resolvedMap.get(clientId);
        if (existingResolved) {
          resolvedMap.set(clientId, {
            ...existingResolved,
            uploadStatus: patch.uploadStatus,
            path: patch.path ?? existingResolved.path,
            errorMessage: patch.errorMessage,
          });
        }
        onImageStateChange(clientId, patch);
      },
    });
    return {
      allSucceeded: result.allSucceeded,
      resolvedImages: sourceImages.map((img) => resolvedMap.get(img.clientId) || img),
    };
  };

  const attachOrReconcile = async (
    hydratedProduct: HydratedSavedProductState,
    resolvedImages: T[],
    currentDeletedIds: string[],
    currentExpectedSnapshot: ExpectedProductImageSnapshotEntry[]
  ) => {
    const hasNewImages = resolvedImages.some((img) => !img.isExisting);
    const snapshotIds = currentExpectedSnapshot.map((s) => s.id);
    const currentExistingIds = resolvedImages
      .filter((img) => img.isExisting && img.id)
      .map((img) => img.id as string);
    const orderMatchesSnapshot =
      currentExistingIds.length === snapshotIds.length &&
      currentExistingIds.every((id, idx) => id === snapshotIds[idx]);

    const needsImageRpc =
      hasNewImages || currentDeletedIds.length > 0 || !orderMatchesSnapshot;

    if (!needsImageRpc) {
      return {
        outcome: 'saved' as const,
        hydratedProduct,
        images: resolvedImages,
        deletedIds: currentDeletedIds,
        expectedSnapshot: currentExpectedSnapshot,
      };
    }

    if (resolvedImages.some((img) => !img.isExisting && (!img.path || img.uploadStatus !== 'uploaded'))) {
      return {
        outcome: 'image_recovery' as const,
        stage: 'upload_failed' as const,
        error:
          'Product details are saved, but some selected images are not uploaded yet. Retry uploading failed images or remove them before retrying.',
        hydratedProduct,
        images: resolvedImages,
        deletedIds: currentDeletedIds,
        expectedSnapshot: currentExpectedSnapshot,
      };
    }

    const imageOrders = buildImageOrderPayload(resolvedImages);

    try {
      const attachResult = await attachImages({
        productId: hydratedProduct.productId,
        altText,
        imageOrders,
        expectedImages: currentExpectedSnapshot,
        deletedImages: currentDeletedIds,
        slug: hydratedProduct.slug,
        oldSlug,
      });

      if ('success' in attachResult && attachResult.success) {
        const persisted = attachResult.images || [];
        const nextSnapshot =
          attachResult.expectedImages ||
          persisted.map((row, idx) => ({
            id: row.id,
            display_order: typeof row.displayOrder === 'number' ? row.displayOrder : idx,
          }));
        const nextImages = persisted.map((row) => fromPersistedRecord(row));
        return {
          outcome: 'saved' as const,
          hydratedProduct,
          images: nextImages,
          deletedIds: [],
          expectedSnapshot: nextSnapshot,
          warning: attachResult.warning,
        };
      }

      const errorMsg =
        'error' in attachResult && attachResult.error
          ? attachResult.error
          : 'Failed to attach product images.';
      return {
        outcome: 'image_recovery' as const,
        stage: 'attach_failed' as const,
        isStaleEdit: 'isStaleEdit' in attachResult ? Boolean(attachResult.isStaleEdit) : false,
        error: `Product "${altText}" (${hydratedProduct.sku}) is saved, but saving images failed: ${errorMsg}`,
        hydratedProduct,
        images: resolvedImages,
        deletedIds: currentDeletedIds,
        expectedSnapshot: currentExpectedSnapshot,
      };
    } catch {
      // Ambiguous failure: network error or lost response — reload persisted DB image state
      // and reconcile with desired configuration; NEVER blindly reset expectedSnapshot to [].
      try {
        const reloaded = await reloadPersistedImages(hydratedProduct.productId);
        if (!reloaded || reloaded.error || !Array.isArray(reloaded.images)) {
          return {
            outcome: 'image_recovery' as const,
            stage: 'attach_ambiguous_reload_failed' as const,
            error:
              'Image attachment response was lost and current saved images could not be reloaded. Check your connection and retry image attachment.',
            hydratedProduct,
            images: resolvedImages,
            deletedIds: currentDeletedIds,
            expectedSnapshot: currentExpectedSnapshot,
          };
        }

        const reconciled = reconcileImagesWithPersistedState({
          desiredImages: resolvedImages,
          deletedIds: currentDeletedIds,
          persistedImages: reloaded.images,
          fromPersistedRecord,
        });

        if (reconciled.alreadyCommittedAllDesired) {
          return {
            outcome: 'saved' as const,
            hydratedProduct,
            images: reconciled.reconciledImages,
            deletedIds: [],
            expectedSnapshot: reconciled.nextExpectedSnapshot,
          };
        }

        return {
          outcome: 'image_recovery' as const,
          stage: 'attach_ambiguous_reconciled' as const,
          concurrentChangesDetected: reconciled.concurrentChangesDetected,
          error: reconciled.concurrentChangesDetected
            ? 'Image attachment connection was interrupted and other changes were detected in saved product images. The image list has been reconciled — review and click Retry Image Save.'
            : 'Image attachment connection was interrupted. The image list has been reconciled against saved database state — click Retry Image Save to finish.',
          hydratedProduct,
          images: reconciled.reconciledImages,
          deletedIds: reconciled.nextDeletedIds,
          expectedSnapshot: reconciled.nextExpectedSnapshot,
        };
      } catch {
        return {
          outcome: 'image_recovery' as const,
          stage: 'attach_ambiguous_reload_failed' as const,
          error:
            'Image attachment response was lost and current saved images could not be reloaded. Check your connection and retry image attachment.',
          hydratedProduct,
          images: resolvedImages,
          deletedIds: currentDeletedIds,
          expectedSnapshot: currentExpectedSnapshot,
        };
      }
    }
  };

  // Case 1: Image-only recovery after product creation or metadata update already committed
  if (isImageOnlyRetry && existingProduct) {
    const { allSucceeded, resolvedImages } = await runUploadsForProduct(
      images,
      existingProduct.productId
    );
    if (!allSucceeded) {
      return {
        outcome: 'image_recovery',
        stage: 'upload_failed',
        error:
          'Product details are already saved, but one or more image uploads failed. Retry failed uploads or remove them to finish.',
        hydratedProduct: existingProduct,
        images: resolvedImages,
        deletedIds,
        expectedSnapshot,
      };
    }
    return attachOrReconcile(existingProduct, resolvedImages, deletedIds, expectedSnapshot);
  }

  // Case 2: Existing product edit — upload new images before touching metadata
  if (existingProduct) {
    const { allSucceeded, resolvedImages } = await runUploadsForProduct(
      images,
      existingProduct.productId
    );
    if (!allSucceeded) {
      return {
        outcome: 'upload_failed_before_metadata',
        error:
          'One or more images failed to upload. Previously saved product details and images were preserved. Retry failed uploads or remove them before saving.',
        images: resolvedImages,
      };
    }

    let metaResult: SaveProductMetadataResult;
    try {
      metaResult = await saveProductMetadata();
    } catch {
      return {
        outcome: 'metadata_error',
        error:
          'Network error while updating the product. Refresh the product before retrying to confirm whether changes were saved.',
      };
    }

    if (!('success' in metaResult) || !metaResult.success) {
      return {
        outcome: 'metadata_error',
        error: ('error' in metaResult && metaResult.error) || 'Failed to save product details.',
      };
    }

    const hydratedProduct: HydratedSavedProductState = {
      productId: metaResult.productId,
      variantId: metaResult.variantId,
      slug: metaResult.slug,
      sku: metaResult.sku,
      variants: metaResult.variants,
    };

    return attachOrReconcile(hydratedProduct, resolvedImages, deletedIds, expectedSnapshot);
  }

  // Case 3: New product — persist product & variants ONCE first, then upload product-owned images & attach atomically
  let createResult: SaveProductMetadataResult;
  try {
    createResult = await saveProductMetadata();
  } catch {
    return {
      outcome: 'ambiguous_create',
      error:
        'The product creation response was lost due to a network error. Verify whether the product was created before submitting again to prevent duplicate products, SKUs, or stock entries.',
    };
  }

  if (!('success' in createResult) || !createResult.success || !createResult.productId) {
    if ('isAmbiguousCreate' in createResult && createResult.isAmbiguousCreate) {
      return {
        outcome: 'ambiguous_create',
        error: createResult.error,
      };
    }
    return {
      outcome: 'metadata_error',
      error:
        ('error' in createResult && createResult.error) || 'Failed to create product.',
    };
  }

  const hydratedProduct: HydratedSavedProductState = {
    productId: createResult.productId,
    variantId: createResult.variantId,
    slug: createResult.slug,
    sku: createResult.sku,
    variants: createResult.variants,
  };

  if (images.length === 0) {
    return {
      outcome: 'saved',
      hydratedProduct,
      images: [],
      deletedIds: [],
      expectedSnapshot: [],
    };
  }

  const { allSucceeded, resolvedImages } = await runUploadsForProduct(
    images,
    hydratedProduct.productId
  );
  if (!allSucceeded) {
    return {
      outcome: 'image_recovery',
      stage: 'upload_failed',
      error: `Product "${altText}" (${hydratedProduct.sku}) was created, but one or more image uploads failed. Retry failed uploads or complete image saving without recreating the product.`,
      hydratedProduct,
      images: resolvedImages,
      deletedIds: [],
      expectedSnapshot: [],
    };
  }

  return attachOrReconcile(hydratedProduct, resolvedImages, [], []);
}

export interface CreationAttemptFingerprint {
  name: string;
  baseSlug: string;
  productType: 'simple' | 'variable';
  categoryId: string | null;
  brand: string | null;
  material: string | null;
  price: number | null;
  variantCount: number;
}

export type CreationAttemptRecord =
  | {
      status: 'in_flight';
      startedAtMs: number;
      fingerprint: CreationAttemptFingerprint;
      preExistingIds: string[];
    }
  | {
      status: 'completed';
      startedAtMs: number;
      completedAtMs: number;
      productId: string;
      slug: string;
    }
  | {
      status: 'failed';
      startedAtMs: number;
      completedAtMs: number;
      error: string;
    }
  | {
      status: 'uncertain';
      startedAtMs: number;
      completedAtMs: number;
      preExistingIds: string[];
    };

export interface ProductReconciliationCandidate {
  id: string;
  name: string;
  slug: string;
  productType: 'simple' | 'variable';
  categoryId: string | null;
  brand: string | null;
  material: string | null;
  price: number | null;
  variantCount: number;
  createdAtMs: number | null;
}

export type CreationReconciliationResolution =
  | { status: 'found'; productId: string; source: 'ledger' }
  | { status: 'in_flight'; message: string }
  | { status: 'definitely_not_created'; error: string; message: string }
  | {
      status: 'uncertain';
      reason:
        | 'no_match_possible_in_flight'
        | 'unconfirmed_candidate_match'
        | 'multiple_matches'
        | 'ledger_uncertain';
      candidateCount?: number;
      message: string;
    };

function normalizeNullableString(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function matchesCreationAttemptFingerprint(
  candidate: ProductReconciliationCandidate,
  fingerprint: CreationAttemptFingerprint,
  excludedIds: ReadonlySet<string>,
  attemptStartedAtMs?: number | null
): boolean {
  if (!candidate.id || excludedIds.has(candidate.id)) {
    return false;
  }

  if (candidate.name.trim() !== fingerprint.name.trim()) {
    return false;
  }

  const baseSlug = fingerprint.baseSlug.trim();
  if (
    candidate.slug !== baseSlug &&
    !candidate.slug.startsWith(`${baseSlug}-`)
  ) {
    return false;
  }

  if (candidate.productType !== fingerprint.productType) {
    return false;
  }

  if (normalizeNullableString(candidate.categoryId) !== normalizeNullableString(fingerprint.categoryId)) {
    return false;
  }

  if (normalizeNullableString(candidate.brand) !== normalizeNullableString(fingerprint.brand)) {
    return false;
  }

  if (normalizeNullableString(candidate.material) !== normalizeNullableString(fingerprint.material)) {
    return false;
  }

  if (candidate.variantCount !== fingerprint.variantCount) {
    return false;
  }

  if (fingerprint.productType === 'simple' && fingerprint.price !== null) {
    if (
      candidate.price === null ||
      !Number.isFinite(candidate.price) ||
      Math.round(candidate.price * 100) !== Math.round(fingerprint.price * 100)
    ) {
      return false;
    }
  }

  if (
    typeof attemptStartedAtMs === 'number' &&
    Number.isFinite(attemptStartedAtMs) &&
    candidate.createdAtMs !== null &&
    Number.isFinite(candidate.createdAtMs)
  ) {
    // Allow 5s clock skew tolerance between client initiation and DB created_at
    if (candidate.createdAtMs < attemptStartedAtMs - 5000) {
      return false;
    }
  }

  return true;
}

export function resolveCreationReconciliation({
  ledgerRecord,
  candidates,
  fingerprint,
  excludedIds = [],
  attemptStartedAtMs,
}: {
  ledgerRecord?: CreationAttemptRecord | null;
  candidates: ProductReconciliationCandidate[];
  fingerprint: CreationAttemptFingerprint;
  excludedIds?: string[];
  attemptStartedAtMs?: number | null;
}): CreationReconciliationResolution {
  if (ledgerRecord?.status === 'in_flight') {
    return {
      status: 'in_flight',
      message:
        'The earlier product creation request is still processing on the server. Creation remains locked to prevent duplicates — wait a moment and click Verify Saved Product again.',
    };
  }

  if (ledgerRecord?.status === 'failed') {
    return {
      status: 'definitely_not_created',
      error: ledgerRecord.error,
      message:
        'Verified: the earlier creation attempt failed on the server before saving any product. You can safely review details and submit again.',
    };
  }

  if (ledgerRecord?.status === 'completed') {
    const persisted = candidates.find((c) => c.id === ledgerRecord.productId);
    if (persisted) {
      return {
        status: 'found',
        productId: persisted.id,
        source: 'ledger',
      };
    }
    return {
      status: 'uncertain',
      reason: 'ledger_uncertain',
      message:
        'The server recorded a created product ID that could not be loaded cleanly. Creation remains locked — refresh or check the Products List before retrying.',
    };
  }

  const combinedExcluded = new Set<string>(excludedIds);
  if (ledgerRecord && 'preExistingIds' in ledgerRecord) {
    for (const id of ledgerRecord.preExistingIds) {
      combinedExcluded.add(id);
    }
  }

  const effectiveStartedAtMs =
    typeof attemptStartedAtMs === 'number' && Number.isFinite(attemptStartedAtMs)
      ? attemptStartedAtMs
      : ledgerRecord?.startedAtMs ?? null;

  const matched = candidates.filter((candidate) =>
    matchesCreationAttemptFingerprint(
      candidate,
      fingerprint,
      combinedExcluded,
      effectiveStartedAtMs
    )
  );

  if (matched.length === 1) {
    return {
      status: 'uncertain',
      reason: 'unconfirmed_candidate_match',
      candidateCount: 1,
      message:
        'A recently created product matches these details, but without authoritative confirmation tied to this exact creation request it cannot be automatically linked. Creation remains locked — return to the Products List to verify manually.',
    };
  }

  if (matched.length > 1) {
    return {
      status: 'uncertain',
      reason: 'multiple_matches',
      candidateCount: matched.length,
      message:
        'Multiple recently saved products match these details, so automatic linking was blocked to avoid attaching images to an unrelated product. Return to the Products List to check manually.',
    };
  }

  return {
    status: 'uncertain',
    reason: 'no_match_possible_in_flight',
    candidateCount: 0,
    message:
      'No matching saved product was found yet, and an earlier creation request could still be in flight or running on another worker. Creation remains locked to prevent duplicates — wait a moment and click Verify Saved Product again, or return to the Products List to inspect saved items.',
  };
}

