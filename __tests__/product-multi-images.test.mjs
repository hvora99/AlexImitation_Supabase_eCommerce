import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_PRODUCT_IMAGES,
  MAX_PRODUCT_IMAGE_BYTES,
  MAX_CONCURRENT_IMAGE_UPLOADS,
  detectImageFormatFromBytes,
  validateImageBinary,
  validateAndPartitionImageSelections,
  buildImmutableProductImagePath,
  setPrimaryManagedImage,
  moveManagedImage,
  removeManagedImage,
  buildImageOrderPayload,
  runControlledImageUploads,
  uploadSingleProductImage,
  orchestrateProductSaveAndImages,
  matchesCreationAttemptFingerprint,
  resolveCreationReconciliation,
} from '../src/lib/product-images.ts';
import {
  PRODUCT_IMAGES_BUCKET,
  isValidProductImageBucketPath,
  isProductOwnedImagePath,
  isCanonicalProductImagePath,
  cleanupOrphanProductImages,
  validateProductImageOrdersInput,
  replaceProductImagesViaRpc,
} from '../src/lib/product-image-cleanup.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const WEBP_HEADER = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);
const AVIF_LIKE_HEADER = new Uint8Array([
  0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66,
]);
const TEXT_HEADER = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

test('Magic-byte signature detection and binary validation accept JPEG/PNG/WebP up to 5 MiB and reject spoofed/unsupported/oversized files', () => {
  assert.equal(detectImageFormatFromBytes(JPEG_HEADER), 'jpeg');
  assert.equal(detectImageFormatFromBytes(PNG_HEADER), 'png');
  assert.equal(detectImageFormatFromBytes(WEBP_HEADER), 'webp');
  assert.equal(detectImageFormatFromBytes(AVIF_LIKE_HEADER), null);
  assert.equal(detectImageFormatFromBytes(TEXT_HEADER), null);

  const okExactLimit = validateImageBinary({
    name: 'exact.webp',
    size: MAX_PRODUCT_IMAGE_BYTES,
    reportedMimeType: 'image/webp',
    headerBytes: WEBP_HEADER,
  });
  assert.equal(okExactLimit.valid, true);
  if (okExactLimit.valid) {
    assert.equal(okExactLimit.extension, 'webp');
    assert.equal(okExactLimit.mimeType, 'image/webp');
  }

  const tooBig = validateImageBinary({
    name: 'huge.jpg',
    size: MAX_PRODUCT_IMAGE_BYTES + 1,
    reportedMimeType: 'image/jpeg',
    headerBytes: JPEG_HEADER,
  });
  assert.equal(tooBig.valid, false);
  assert.match(tooBig.error, /5 MiB/i);

  const emptyFile = validateImageBinary({
    name: 'empty.png',
    size: 0,
    reportedMimeType: 'image/png',
    headerBytes: PNG_HEADER,
  });
  assert.equal(emptyFile.valid, false);

  const avifRejected = validateImageBinary({
    name: 'photo.avif',
    size: 1024,
    reportedMimeType: 'image/avif',
    headerBytes: AVIF_LIKE_HEADER,
  });
  assert.equal(avifRejected.valid, false);

  // Spoofed extension/MIME: SVG text claiming image/jpeg must be rejected
  const spoofed = validateImageBinary({
    name: 'evil.jpg',
    size: 512,
    reportedMimeType: 'image/jpeg',
    headerBytes: TEXT_HEADER,
  });
  assert.equal(spoofed.valid, false);

  // Mismatched MIME vs magic bytes (PNG bytes claiming image/webp) must be rejected
  const mismatched = validateImageBinary({
    name: 'fake.webp',
    size: 512,
    reportedMimeType: 'image/webp',
    headerBytes: PNG_HEADER,
  });
  assert.equal(mismatched.valid, false);
});

test('Mixed valid and invalid file selections, duplicate prevention, and max 10 image limit preserve valid selections', () => {
  const candidates = [
    {
      name: 'ring-1.jpg',
      size: 1000,
      lastModified: 100,
      reportedMimeType: 'image/jpeg',
      headerBytes: JPEG_HEADER,
      contentHash: 'hash-1',
      payload: 'file-1',
    },
    {
      name: 'bad-spoofed.jpg',
      size: 400,
      lastModified: 101,
      reportedMimeType: 'image/jpeg',
      headerBytes: TEXT_HEADER,
      contentHash: 'hash-bad',
      payload: 'file-bad',
    },
    {
      name: 'ring-1-renamed-copy.jpg',
      size: 1000,
      lastModified: 200,
      reportedMimeType: 'image/jpeg',
      headerBytes: JPEG_HEADER,
      contentHash: 'hash-1', // duplicate by contentHash
      payload: 'file-dup-hash',
    },
    {
      name: 'ring-2.png',
      size: 2000,
      lastModified: 102,
      reportedMimeType: 'image/png',
      headerBytes: PNG_HEADER,
      contentHash: 'hash-2',
      payload: 'file-2',
    },
    {
      name: 'too-large.webp',
      size: MAX_PRODUCT_IMAGE_BYTES + 10,
      lastModified: 103,
      reportedMimeType: 'image/webp',
      headerBytes: WEBP_HEADER,
      contentHash: 'hash-big',
      payload: 'file-big',
    },
  ];

  const mixed = validateAndPartitionImageSelections({
    existingCount: 0,
    candidates,
    maxImages: MAX_PRODUCT_IMAGES,
  });

  assert.deepEqual(
    mixed.accepted.map((a) => a.payload),
    ['file-1', 'file-2']
  );
  assert.equal(mixed.errors.length, 3);

  // Already 8 existing images + 1 existing key -> max 10 allows 2 more valid unique files and rejects 3rd
  const capacityCheck = validateAndPartitionImageSelections({
    existingCount: 8,
    existingSelectionKeys: ['existing.jpg::500::1'],
    existingContentHashes: ['existing-hash'],
    candidates: [
      {
        name: 'existing.jpg',
        size: 500,
        lastModified: 1,
        reportedMimeType: 'image/jpeg',
        headerBytes: JPEG_HEADER,
        contentHash: 'different-hash',
        payload: 'dup-key',
      },
      {
        name: 'new-9.webp',
        size: 800,
        lastModified: 10,
        reportedMimeType: 'image/webp',
        headerBytes: WEBP_HEADER,
        contentHash: 'hash-9',
        payload: 'ok-9',
      },
      {
        name: 'new-10.png',
        size: 900,
        lastModified: 11,
        reportedMimeType: 'image/png',
        headerBytes: PNG_HEADER,
        contentHash: 'hash-10',
        payload: 'ok-10',
      },
      {
        name: 'new-11.jpg',
        size: 950,
        lastModified: 12,
        reportedMimeType: 'image/jpeg',
        headerBytes: JPEG_HEADER,
        contentHash: 'hash-11',
        payload: 'over-limit-11',
      },
    ],
  });

  assert.deepEqual(
    capacityCheck.accepted.map((a) => a.payload),
    ['ok-9', 'ok-10']
  );
  assert.equal(capacityCheck.errors.length, 2);
});

test('Controlled concurrency upload runner caps concurrency at 2, handles partial failure, and retries only failed items', async () => {
  let activeUploads = 0;
  let peakConcurrency = 0;
  const attemptsByClientId = new Map();

  let items = [
    { clientId: 'existing-0', isExisting: true, id: 'db-0', uploadStatus: 'existing' },
    { clientId: 'new-1', isExisting: false, uploadStatus: 'pending' },
    { clientId: 'new-2', isExisting: false, uploadStatus: 'pending' },
    { clientId: 'new-3', isExisting: false, uploadStatus: 'pending' },
    { clientId: 'new-4', isExisting: false, uploadStatus: 'pending' },
  ];

  const applyPatch = (clientId, patch) => {
    items = items.map((item) => (item.clientId === clientId ? { ...item, ...patch } : item));
  };

  let failNew2Once = true;
  const firstRun = await runControlledImageUploads({
    items,
    maxConcurrency: 5, // must be clamped to MAX_CONCURRENT_IMAGE_UPLOADS (2)
    onItemStateChange: applyPatch,
    uploadItem: async (item) => {
      attemptsByClientId.set(item.clientId, (attemptsByClientId.get(item.clientId) || 0) + 1);
      activeUploads++;
      peakConcurrency = Math.max(peakConcurrency, activeUploads);
      await new Promise((r) => setTimeout(r, 15));
      activeUploads--;

      if (item.clientId === 'new-2' && failNew2Once) {
        failNew2Once = false;
        return { error: 'Temporary network timeout' };
      }
      return { success: true, path: `prod-1/${item.clientId}.jpg` };
    },
  });

  assert.ok(peakConcurrency <= MAX_CONCURRENT_IMAGE_UPLOADS, `Peak concurrency was ${peakConcurrency}`);
  assert.equal(firstRun.allSucceeded, false);
  assert.equal(firstRun.totalQueued, 4);
  assert.equal(firstRun.succeeded, 3);
  assert.equal(firstRun.failed, 1);
  assert.equal(items.find((i) => i.clientId === 'new-1')?.uploadStatus, 'uploaded');
  assert.equal(items.find((i) => i.clientId === 'new-2')?.uploadStatus, 'failed');
  assert.equal(items.find((i) => i.clientId === 'new-3')?.uploadStatus, 'uploaded');
  assert.equal(items.find((i) => i.clientId === 'new-4')?.uploadStatus, 'uploaded');

  // Retry: ONLY new-2 should be uploaded again!
  const retryRun = await runControlledImageUploads({
    items,
    maxConcurrency: 2,
    onItemStateChange: applyPatch,
    uploadItem: async (item) => {
      attemptsByClientId.set(item.clientId, (attemptsByClientId.get(item.clientId) || 0) + 1);
      return { success: true, path: `prod-1/${item.clientId}-retry.jpg` };
    },
  });

  assert.equal(retryRun.allSucceeded, true);
  assert.equal(retryRun.totalQueued, 1);
  assert.equal(retryRun.succeeded, 1);
  assert.equal(attemptsByClientId.get('existing-0'), undefined);
  assert.equal(attemptsByClientId.get('new-1'), 1);
  assert.equal(attemptsByClientId.get('new-2'), 2);
  assert.equal(attemptsByClientId.get('new-3'), 1);
  assert.equal(attemptsByClientId.get('new-4'), 1);
});

test('Primary image selection, up/down reordering, and primary removal promotion maintain display_order consistency', () => {
  let list = [
    { clientId: 'a', isExisting: true, id: 'id-a', path: 'p1/a.jpg' },
    { clientId: 'b', isExisting: true, id: 'id-b', path: 'p1/b.jpg' },
    { clientId: 'c', isExisting: false, path: 'p1/c.webp' },
  ];

  // Set C as primary -> moves C to index 0
  list = setPrimaryManagedImage(list, 2);
  assert.deepEqual(list.map((i) => i.clientId), ['c', 'a', 'b']);

  // Move B up (index 2 -> 1)
  list = moveManagedImage(list, 2, 1);
  assert.deepEqual(list.map((i) => i.clientId), ['c', 'b', 'a']);

  assert.deepEqual(buildImageOrderPayload(list), [
    { isNew: false, id: undefined, path: 'p1/c.webp', displayOrder: 0 },
    { isNew: false, id: 'id-b', path: undefined, displayOrder: 1 },
    { isNew: false, id: 'id-a', path: undefined, displayOrder: 2 },
  ].map((entry, idx) =>
    idx === 0 ? { isNew: true, id: undefined, path: 'p1/c.webp', displayOrder: 0 } : entry
  ));

  // Remove primary (index 0 = c) -> b is promoted to index 0 (new primary)
  const afterRemovePrimary = removeManagedImage(list, 0);
  assert.equal(afterRemovePrimary.removed?.clientId, 'c');
  assert.deepEqual(afterRemovePrimary.items.map((i) => i.clientId), ['b', 'a']);
  assert.deepEqual(buildImageOrderPayload(afterRemovePrimary.items), [
    { isNew: false, id: 'id-b', path: undefined, displayOrder: 0 },
    { isNew: false, id: 'id-a', path: undefined, displayOrder: 1 },
  ]);
});

test('uploadSingleProductImage generates unique immutable paths with upsert=false and rejects invalid binaries or scopes', async () => {
  const uploadCalls = [];
  const mockStorage = {
    from: (bucket) => ({
      upload: async (objectPath, body, options) => {
        uploadCalls.push({ bucket, objectPath, length: body.byteLength, options });
        return { data: { path: objectPath }, error: null };
      },
    }),
  };

  const validProductId = '11111111-1111-4111-8111-111111111111';
  const ok = await uploadSingleProductImage({
    storage: mockStorage,
    productId: validProductId,
    uuid: '22222222-2222-4222-8222-222222222222',
    file: {
      name: '../../weird name.png',
      size: PNG_HEADER.byteLength,
      type: 'image/png',
      bytes: PNG_HEADER,
    },
  });

  assert.equal(ok.success, true);
  assert.equal(ok.path, `${validProductId}/22222222-2222-4222-8222-222222222222.png`);
  assert.equal(uploadCalls.length, 1);
  assert.equal(uploadCalls[0].bucket, PRODUCT_IMAGES_BUCKET);
  assert.deepEqual(uploadCalls[0].options, { contentType: 'image/png', upsert: false });

  // Rejects missing productId / non-UUID scope — no new draft-* uploads
  const badScope = await uploadSingleProductImage({
    storage: mockStorage,
    productId: 'draft-session-abc123',
    file: {
      name: 'ok.jpg',
      size: JPEG_HEADER.byteLength,
      type: 'image/jpeg',
      bytes: JPEG_HEADER,
    },
  });
  assert.ok(badScope.error);
  assert.equal(uploadCalls.length, 1);

  // Spoofed file must not touch Storage
  const bad = await uploadSingleProductImage({
    storage: mockStorage,
    productId: validProductId,
    file: {
      name: 'spoofed.jpg',
      size: TEXT_HEADER.byteLength,
      type: 'image/jpeg',
      bytes: TEXT_HEADER,
    },
  });
  assert.ok(bad.error);
  assert.equal(uploadCalls.length, 1);

  assert.throws(() =>
    buildImmutableProductImagePath({
      scopeId: '../escape',
      extension: 'jpg',
      uuid: '22222222-2222-4222-8222-222222222222',
    })
  );
});

test('Storage path validation enforces canonical UUID format for new attachments and conservative Storage retention', async () => {
  const validProd = '11111111-1111-4111-8111-111111111111';
  const validUuid = '22222222-2222-4222-8222-222222222222';
  assert.equal(isValidProductImageBucketPath('prod-1/uuid-1.webp'), true);
  assert.equal(isValidProductImageBucketPath('https://cdn.example.com/a.jpg'), false);
  assert.equal(isValidProductImageBucketPath('category-images/cat-1/a.jpg'), false);
  assert.equal(isValidProductImageBucketPath('product-images/prod-1/a.jpg'), false);
  assert.equal(isValidProductImageBucketPath('../prod-1/a.jpg'), false);
  assert.equal(isProductOwnedImagePath('prod-1/uuid-1.webp', 'prod-1'), true);
  assert.equal(isProductOwnedImagePath('prod-2/uuid-1.webp', 'prod-1'), false);
  assert.equal(isCanonicalProductImagePath(`${validProd}/${validUuid}.webp`, validProd), true);
  assert.equal(isCanonicalProductImagePath(`${validProd}/not-a-uuid.webp`, validProd), false);
  assert.equal(isCanonicalProductImagePath(`draft-abc/${validUuid}.webp`, validProd), false);

  let removeCalled = false;
  const conservativeResult = await cleanupOrphanProductImages({
    productId: validProd,
    candidatePaths: [`${validProd}/${validUuid}.webp`],
    supabase: {
      from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }),
      storage: {
        from: () => ({
          remove: async () => {
            removeCalled = true;
            return { error: null };
          },
        }),
      },
    },
  });

  assert.equal(removeCalled, false);
  assert.equal(conservativeResult.imageCleanupSuccess, false);
  assert.match(conservativeResult.warning || '', /retained in storage/i);
});

test('replaceProductImagesViaRpc preserves existing images on RPC/stale failure and retains Storage objects conservatively', async () => {
  const productId = '11111111-1111-4111-8111-111111111111';
  const existingId1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const existingId2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const newUuid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  // 1. Concurrent stale edit rejection preserves existing rows & emits zero storage deletions
  let storageRemovedCount = 0;
  const staleRes = await replaceProductImagesViaRpc({
    productId,
    altText: 'Necklace',
    orders: [
      { isNew: false, id: existingId2 },
      { isNew: true, path: `${productId}/${newUuid}.webp` },
    ],
    expectedSnapshot: [
      { id: existingId1, display_order: 0 },
      { id: existingId2, display_order: 1 },
    ],
    deletedIds: [existingId1],
    supabase: {
      rpc: async () => ({
        data: null,
        error: { message: 'Stale image edit: Product images were modified concurrently by another session.' },
      }),
      from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }),
      storage: {
        from: () => ({
          remove: async () => {
            storageRemovedCount++;
            return { error: null };
          },
        }),
      },
    },
  });
  assert.equal(staleRes.success, false);
  assert.equal(staleRes.isStaleEdit, true);
  assert.equal(storageRemovedCount, 0);

  // 2. Successful replacement with candidate_orphan_paths uses conservative Storage cleanup (retains & warns)
  const rpcArgsCaptured = [];
  const okRes = await replaceProductImagesViaRpc({
    productId,
    altText: 'Necklace',
    orders: [
      { isNew: true, path: `${productId}/${newUuid}.webp` },
      { isNew: false, id: existingId2 },
    ],
    expectedSnapshot: [
      { id: existingId1, display_order: 0 },
      { id: existingId2, display_order: 1 },
    ],
    deletedIds: [existingId1],
    supabase: {
      rpc: async (fn, args) => {
        rpcArgsCaptured.push({ fn, args });
        return {
          data: {
            success: true,
            product_id: productId,
            images: [
              { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', url: `${productId}/${newUuid}.webp`, display_order: 0 },
              { id: existingId2, url: 'draft-legacy/retained.jpg', display_order: 1 },
            ],
            candidate_orphan_paths: [`${productId}/${existingId1}.jpg`],
          },
          error: null,
        };
      },
      from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }),
      storage: {
        from: () => ({
          remove: async () => {
            storageRemovedCount++;
            return { error: null };
          },
        }),
      },
    },
  });
  assert.equal(okRes.success, true);
  assert.equal(storageRemovedCount, 0);
  assert.match(okRes.warning || '', /retained in storage/i);
  assert.equal(rpcArgsCaptured[0].fn, 'replace_product_images');
  assert.deepEqual(rpcArgsCaptured[0].args.p_desired_images, [
    { is_new: true, url: `${productId}/${newUuid}.webp` },
    { is_new: false, id: existingId2 },
  ]);

  // 3. Rejects deleted-and-kept conflicts and non-canonical new paths before DB mutation
  const invalidPayload = validateProductImageOrdersInput({
    imageOrders: [{ isNew: false, id: existingId1 }],
    deletedImages: [existingId1],
    expectedImages: [{ id: existingId1, display_order: 0 }],
    productId,
    hasExistingProduct: true,
  });
  assert.equal(invalidPayload.valid, false);

  const nonCanonicalNew = validateProductImageOrdersInput({
    imageOrders: [{ isNew: true, path: 'draft-old/non-canonical.jpg' }],
    deletedImages: [],
    expectedImages: [],
    productId,
    hasExistingProduct: true,
  });
  assert.equal(nonCanonicalNew.valid, false);
});

test('Simple product creation followed by upload failure -> image-only recovery without duplicate creation, SKU, or stock movement', async () => {
  const productId = '11111111-1111-4111-8111-111111111111';
  const variantId = '22222222-2222-4222-8222-222222222222';
  const imgUuid1 = '33333333-3333-4333-8333-333333333333';
  const imgUuid2 = '44444444-4444-4444-8444-444444444444';

  let metadataCreateCalls = 0;
  let attachCalls = 0;
  let failSecondImageOnce = true;

  let uiImages = [
    { clientId: 'c1', isExisting: false, fileName: 'a.jpg', preview: 'blob:1', uploadStatus: 'pending' },
    { clientId: 'c2', isExisting: false, fileName: 'b.png', preview: 'blob:2', uploadStatus: 'pending' },
  ];

  const applyPatch = (clientId, patch) => {
    uiImages = uiImages.map((item) => (item.clientId === clientId ? { ...item, ...patch } : item));
  };

  const firstAttempt = await orchestrateProductSaveAndImages({
    existingProduct: null,
    isImageOnlyRetry: false,
    altText: 'Gold Studs',
    images: uiImages,
    deletedIds: [],
    expectedSnapshot: [],
    saveProductMetadata: async () => {
      metadataCreateCalls++;
      return {
        success: true,
        productId,
        variantId,
        slug: 'gold-studs',
        sku: 'ALEX26120001',
        variants: [
          {
            id: variantId,
            sku: 'ALEX26120001',
            attributes: {},
            stock_quantity: 25,
            is_default: true,
            is_active: true,
          },
        ],
      };
    },
    uploadImage: async (item, targetPid) => {
      assert.equal(targetPid, productId);
      if (item.clientId === 'c2' && failSecondImageOnce) {
        failSecondImageOnce = false;
        return { error: 'Network timeout' };
      }
      const ext = item.clientId === 'c1' ? 'jpg' : 'png';
      const uuid = item.clientId === 'c1' ? imgUuid1 : imgUuid2;
      return { success: true, path: `${targetPid}/${uuid}.${ext}` };
    },
    onImageStateChange: applyPatch,
    attachImages: async () => {
      attachCalls++;
      return { success: true, images: [], expectedImages: [] };
    },
    reloadPersistedImages: async () => ({ images: [], expectedImages: [] }),
    fromPersistedRecord: (r) => ({
      clientId: r.id,
      isExisting: true,
      id: r.id,
      path: r.path,
      preview: r.signedUrl,
      fileName: r.path,
      uploadStatus: 'existing',
    }),
  });

  assert.equal(metadataCreateCalls, 1);
  assert.equal(attachCalls, 0);
  assert.equal(firstAttempt.outcome, 'image_recovery');
  if (firstAttempt.outcome !== 'image_recovery') return;
  assert.equal(firstAttempt.stage, 'upload_failed');
  assert.equal(firstAttempt.hydratedProduct.productId, productId);
  assert.equal(firstAttempt.hydratedProduct.sku, 'ALEX26120001');
  assert.equal(firstAttempt.hydratedProduct.variants[0].stock_quantity, 25);

  // Retry: image-only recovery must NOT invoke saveProductMetadata again and only uploads failed image c2
  const uploadedOnRetry = [];
  const retryAttempt = await orchestrateProductSaveAndImages({
    existingProduct: firstAttempt.hydratedProduct,
    isImageOnlyRetry: true,
    altText: 'Gold Studs',
    images: firstAttempt.images,
    deletedIds: firstAttempt.deletedIds,
    expectedSnapshot: firstAttempt.expectedSnapshot,
    saveProductMetadata: async () => {
      metadataCreateCalls++;
      throw new Error('saveProductMetadata must NOT be called during image-only recovery!');
    },
    uploadImage: async (item, targetPid) => {
      uploadedOnRetry.push(item.clientId);
      return { success: true, path: `${targetPid}/${imgUuid2}.png` };
    },
    onImageStateChange: applyPatch,
    attachImages: async ({ productId: pid, imageOrders, expectedImages }) => {
      attachCalls++;
      assert.equal(pid, productId);
      assert.deepEqual(expectedImages, []);
      assert.deepEqual(imageOrders, [
        { isNew: true, id: undefined, path: `${productId}/${imgUuid1}.jpg`, displayOrder: 0 },
        { isNew: true, id: undefined, path: `${productId}/${imgUuid2}.png`, displayOrder: 1 },
      ]);
      return {
        success: true,
        images: [
          { id: '55555555-5555-4555-8555-555555555555', path: `${productId}/${imgUuid1}.jpg`, signedUrl: 's1', displayOrder: 0 },
          { id: '66666666-6666-4666-8666-666666666666', path: `${productId}/${imgUuid2}.png`, signedUrl: 's2', displayOrder: 1 },
        ],
        expectedImages: [
          { id: '55555555-5555-4555-8555-555555555555', display_order: 0 },
          { id: '66666666-6666-4666-8666-666666666666', display_order: 1 },
        ],
      };
    },
    reloadPersistedImages: async () => ({ images: [], expectedImages: [] }),
    fromPersistedRecord: (r) => ({
      clientId: r.id,
      isExisting: true,
      id: r.id,
      path: r.path,
      preview: r.signedUrl,
      fileName: r.path,
      uploadStatus: 'existing',
    }),
  });

  assert.equal(metadataCreateCalls, 1);
  assert.deepEqual(uploadedOnRetry, ['c2']);
  assert.equal(attachCalls, 1);
  assert.equal(retryAttempt.outcome, 'saved');
});

test('Variable product creation followed by upload or attachment failure -> hydrates all variants & recovers without duplicate SKUs or opening stock', async () => {
  const productId = '11111111-1111-4111-8111-111111111111';
  const v1 = '22222222-2222-4222-8222-222222222221';
  const v2 = '22222222-2222-4222-8222-222222222222';
  const imgUuid = '33333333-3333-4333-8333-333333333333';

  let metadataCreateCalls = 0;
  let attachCalls = 0;
  let failAttachOnce = true;

  const first = await orchestrateProductSaveAndImages({
    existingProduct: null,
    isImageOnlyRetry: false,
    altText: 'Temple Necklace',
    images: [{ clientId: 'c1', isExisting: false, fileName: 'n.webp', preview: 'blob:n', uploadStatus: 'pending' }],
    deletedIds: [],
    expectedSnapshot: [],
    saveProductMetadata: async () => {
      metadataCreateCalls++;
      return {
        success: true,
        productId,
        variantId: v1,
        slug: 'temple-necklace',
        sku: 'ALEX26120010',
        variants: [
          { id: v1, sku: 'ALEX26120010', attributes: { Finish: 'Gold' }, stock_quantity: 10, is_default: true, is_active: true },
          { id: v2, sku: 'ALEX26120011', attributes: { Finish: 'Rose' }, stock_quantity: 5, is_default: false, is_active: true },
        ],
      };
    },
    uploadImage: async (_item, targetPid) => ({ success: true, path: `${targetPid}/${imgUuid}.webp` }),
    onImageStateChange: () => {},
    attachImages: async () => {
      attachCalls++;
      if (failAttachOnce) {
        failAttachOnce = false;
        return { success: false, error: 'Database timeout' };
      }
      return {
        success: true,
        images: [{ id: '77777777-7777-4777-8777-777777777777', path: `${productId}/${imgUuid}.webp`, signedUrl: 's', displayOrder: 0 }],
        expectedImages: [{ id: '77777777-7777-4777-8777-777777777777', display_order: 0 }],
      };
    },
    reloadPersistedImages: async () => ({ images: [], expectedImages: [] }),
    fromPersistedRecord: (r) => ({
      clientId: r.id,
      isExisting: true,
      id: r.id,
      path: r.path,
      preview: r.signedUrl,
      fileName: r.path,
      uploadStatus: 'existing',
    }),
  });

  assert.equal(metadataCreateCalls, 1);
  assert.equal(attachCalls, 1);
  assert.equal(first.outcome, 'image_recovery');
  if (first.outcome !== 'image_recovery') return;
  assert.equal(first.stage, 'attach_failed');
  assert.equal(first.hydratedProduct.variants.length, 2);
  assert.equal(first.hydratedProduct.variants[1].sku, 'ALEX26120011');
  assert.equal(first.hydratedProduct.variants[1].stock_quantity, 5);

  const retry = await orchestrateProductSaveAndImages({
    existingProduct: first.hydratedProduct,
    isImageOnlyRetry: true,
    altText: 'Temple Necklace',
    images: first.images,
    deletedIds: first.deletedIds,
    expectedSnapshot: first.expectedSnapshot,
    saveProductMetadata: async () => {
      metadataCreateCalls++;
      throw new Error('Must not recreate variable product on retry');
    },
    uploadImage: async () => {
      throw new Error('Already uploaded image must not re-upload');
    },
    onImageStateChange: () => {},
    attachImages: async () => {
      attachCalls++;
      return {
        success: true,
        images: [{ id: '77777777-7777-4777-8777-777777777777', path: `${productId}/${imgUuid}.webp`, signedUrl: 's', displayOrder: 0 }],
        expectedImages: [{ id: '77777777-7777-4777-8777-777777777777', display_order: 0 }],
      };
    },
    reloadPersistedImages: async () => ({ images: [], expectedImages: [] }),
    fromPersistedRecord: (r) => ({
      clientId: r.id,
      isExisting: true,
      id: r.id,
      path: r.path,
      preview: r.signedUrl,
      fileName: r.path,
      uploadStatus: 'existing',
    }),
  });

  assert.equal(metadataCreateCalls, 1);
  assert.equal(attachCalls, 2);
  assert.equal(retry.outcome, 'saved');
});

test('Ambiguous image attachment failure reloads persisted state and reconciles snapshot instead of resetting to []', async () => {
  const productId = '11111111-1111-4111-8111-111111111111';
  const existingId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const newUuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const concurrentId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const hydrated = {
    productId,
    variantId: '22222222-2222-4222-8222-222222222222',
    slug: 'anklet',
    sku: 'ALEX26120020',
    variants: [],
  };

  // Subcase A: Response lost AFTER concurrent edit happened and RPC did NOT commit -> snapshot reconciles cleanly to [existingId, concurrentId]
  const resReconciled = await orchestrateProductSaveAndImages({
    existingProduct: hydrated,
    isImageOnlyRetry: true,
    altText: 'Anklet',
    images: [
      { clientId: existingId, isExisting: true, id: existingId, path: 'draft-legacy/1.jpg', preview: 'p1', fileName: '1.jpg', uploadStatus: 'existing' },
      { clientId: 'new-1', isExisting: false, path: `${productId}/${newUuid}.jpg`, preview: 'blob:2', fileName: '2.jpg', uploadStatus: 'uploaded' },
    ],
    deletedIds: [],
    expectedSnapshot: [{ id: existingId, display_order: 0 }],
    saveProductMetadata: async () => ({ success: true, ...hydrated }),
    uploadImage: async () => ({ success: true, path: `${productId}/${newUuid}.jpg` }),
    onImageStateChange: () => {},
    attachImages: async () => {
      throw new Error('504 Gateway Timeout');
    },
    reloadPersistedImages: async () => ({
      images: [
        { id: existingId, path: 'draft-legacy/1.jpg', signedUrl: 's1', displayOrder: 0 },
        { id: concurrentId, path: `${productId}/99999999-9999-4999-8999-999999999999.png`, signedUrl: 's-concurrent', displayOrder: 1 },
      ],
      expectedImages: [
        { id: existingId, display_order: 0 },
        { id: concurrentId, display_order: 1 },
      ],
    }),
    fromPersistedRecord: (r) => ({
      clientId: r.id,
      isExisting: true,
      id: r.id,
      path: r.path,
      preview: r.signedUrl,
      fileName: r.path,
      uploadStatus: 'existing',
    }),
  });

  assert.equal(resReconciled.outcome, 'image_recovery');
  if (resReconciled.outcome !== 'image_recovery') return;
  assert.equal(resReconciled.stage, 'attach_ambiguous_reconciled');
  assert.equal(resReconciled.concurrentChangesDetected, true);
  assert.deepEqual(resReconciled.expectedSnapshot, [
    { id: existingId, display_order: 0 },
    { id: concurrentId, display_order: 1 },
  ]);
  assert.equal(resReconciled.images.length, 3);

  // Subcase B: Response lost AFTER RPC actually committed -> reconciliation detects alreadyCommittedAllDesired = true
  const resCommitted = await orchestrateProductSaveAndImages({
    existingProduct: hydrated,
    isImageOnlyRetry: true,
    altText: 'Anklet',
    images: [
      { clientId: existingId, isExisting: true, id: existingId, path: 'draft-legacy/1.jpg', preview: 'p1', fileName: '1.jpg', uploadStatus: 'existing' },
      { clientId: 'new-1', isExisting: false, path: `${productId}/${newUuid}.jpg`, preview: 'blob:2', fileName: '2.jpg', uploadStatus: 'uploaded' },
    ],
    deletedIds: [],
    expectedSnapshot: [{ id: existingId, display_order: 0 }],
    saveProductMetadata: async () => ({ success: true, ...hydrated }),
    uploadImage: async () => ({ success: true, path: `${productId}/${newUuid}.jpg` }),
    onImageStateChange: () => {},
    attachImages: async () => {
      throw new Error('Connection reset');
    },
    reloadPersistedImages: async () => ({
      images: [
        { id: existingId, path: 'draft-legacy/1.jpg', signedUrl: 's1', displayOrder: 0 },
        { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', path: `${productId}/${newUuid}.jpg`, signedUrl: 's2', displayOrder: 1 },
      ],
    }),
    fromPersistedRecord: (r) => ({
      clientId: r.id,
      isExisting: true,
      id: r.id,
      path: r.path,
      preview: r.signedUrl,
      fileName: r.path,
      uploadStatus: 'existing',
    }),
  });

  assert.equal(resCommitted.outcome, 'saved');
});

test('Ambiguous product creation response blocks automatic resubmission and requires reconciliation', async () => {
  const res = await orchestrateProductSaveAndImages({
    existingProduct: null,
    isImageOnlyRetry: false,
    altText: 'New Ring',
    images: [],
    deletedIds: [],
    expectedSnapshot: [],
    saveProductMetadata: async () => {
      throw new Error('Network error');
    },
    uploadImage: async () => ({ error: 'Should not run' }),
    onImageStateChange: () => {},
    attachImages: async () => ({ error: 'Should not run' }),
    reloadPersistedImages: async () => ({ images: [] }),
    fromPersistedRecord: (r) => ({
      clientId: r.id,
      isExisting: true,
      id: r.id,
      path: r.path,
      preview: r.signedUrl,
      fileName: r.path,
      uploadStatus: 'existing',
    }),
  });

  assert.equal(res.outcome, 'ambiguous_create');
  assert.match(res.error, /verify whether the product was created/i);
});

test('Creation reconciliation prevents unrelated name/slug matches and never unlocks while earlier request may be in flight', () => {
  const existingSameNameId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const newProductId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const attemptStartMs = Date.UTC(2026, 11, 10, 12, 0, 0);

  const fingerprint = {
    name: 'Gold Bangle',
    baseSlug: 'gold-bangle',
    productType: 'simple',
    categoryId: 'cat-bangles',
    brand: 'Alex',
    material: 'Brass',
    price: 499,
    variantCount: 1,
  };

  // 1. Pre-existing unrelated product with identical name + slug must NOT match
  const unrelatedExisting = {
    id: existingSameNameId,
    name: 'Gold Bangle',
    slug: 'gold-bangle',
    productType: 'simple',
    categoryId: 'cat-bangles',
    brand: 'Alex',
    material: 'Brass',
    price: 499,
    variantCount: 1,
    createdAtMs: attemptStartMs - 120_000, // created 2 min before attempt
  };

  assert.equal(
    matchesCreationAttemptFingerprint(
      unrelatedExisting,
      fingerprint,
      new Set([existingSameNameId]),
      attemptStartMs
    ),
    false
  );

  // Even without excludedIds, created_at earlier than attemptStartMs - 5s must be rejected
  assert.equal(
    matchesCreationAttemptFingerprint(unrelatedExisting, fingerprint, new Set(), attemptStartMs),
    false
  );

  // 2. Different price / category / variantCount created AFTER attemptStartMs must NOT match
  const otherAdminProduct = {
    id: newProductId,
    name: 'Gold Bangle',
    slug: 'gold-bangle-2',
    productType: 'simple',
    categoryId: 'cat-bangles',
    brand: 'Alex',
    material: 'Brass',
    price: 899, // different price
    variantCount: 1,
    createdAtMs: attemptStartMs + 500,
  };

  const emptyAfterFiltering = resolveCreationReconciliation({
    ledgerRecord: null,
    candidates: [unrelatedExisting, otherAdminProduct],
    fingerprint,
    excludedIds: [existingSameNameId],
    attemptStartedAtMs: attemptStartMs,
  });
  // Empty lookup with no server-recorded 'failed' MUST remain uncertain (never unlock fresh create!)
  assert.equal(emptyAfterFiltering.status, 'uncertain');
  assert.equal(emptyAfterFiltering.reason, 'no_match_possible_in_flight');

  // 3. In-flight ledger record MUST keep creation locked
  const inFlight = resolveCreationReconciliation({
    ledgerRecord: {
      status: 'in_flight',
      startedAtMs: attemptStartMs,
      fingerprint,
      preExistingIds: [existingSameNameId],
    },
    candidates: [],
    fingerprint,
    excludedIds: [existingSameNameId],
    attemptStartedAtMs: attemptStartMs,
  });
  assert.equal(inFlight.status, 'in_flight');

  // 4. Single unrelated product matching fallback fingerprint (without authoritative ledger association) MUST stay uncertain
  const singleUnconfirmedFallback = resolveCreationReconciliation({
    ledgerRecord: null,
    candidates: [
      { ...unrelatedExisting, id: '11111111-1111-4111-8111-111111111112', slug: 'gold-bangle-2', createdAtMs: attemptStartMs + 100 },
    ],
    fingerprint,
    excludedIds: [existingSameNameId],
    attemptStartedAtMs: attemptStartMs,
  });
  assert.equal(singleUnconfirmedFallback.status, 'uncertain');
  assert.equal(singleUnconfirmedFallback.reason, 'unconfirmed_candidate_match');
  assert.equal(singleUnconfirmedFallback.candidateCount, 1);

  // 5. Multiple ambiguous candidates MUST also stay uncertain rather than guessing
  const multiMatch = resolveCreationReconciliation({
    ledgerRecord: null,
    candidates: [
      { ...unrelatedExisting, id: '11111111-1111-4111-8111-111111111112', slug: 'gold-bangle-2', createdAtMs: attemptStartMs + 100 },
      { ...unrelatedExisting, id: '11111111-1111-4111-8111-111111111113', slug: 'gold-bangle-3', createdAtMs: attemptStartMs + 200 },
    ],
    fingerprint,
    excludedIds: [existingSameNameId],
    attemptStartedAtMs: attemptStartMs,
  });
  assert.equal(multiMatch.status, 'uncertain');
  assert.equal(multiMatch.reason, 'multiple_matches');

  // 6. Completed ledger record resolves directly by created productId even when unrelated products match name/slug
  const ledgerCompleted = resolveCreationReconciliation({
    ledgerRecord: {
      status: 'completed',
      startedAtMs: attemptStartMs,
      completedAtMs: attemptStartMs + 400,
      productId: newProductId,
      slug: 'gold-bangle-2',
    },
    candidates: [
      unrelatedExisting,
      { ...unrelatedExisting, id: newProductId, slug: 'gold-bangle-2', createdAtMs: attemptStartMs + 300 },
    ],
    fingerprint,
    excludedIds: [existingSameNameId],
    attemptStartedAtMs: attemptStartMs,
  });
  assert.deepEqual(ledgerCompleted, {
    status: 'found',
    productId: newProductId,
    source: 'ledger',
  });

  // 6. Authoritative failed ledger record is the ONLY condition that unlocks fresh creation
  const failedDefinitive = resolveCreationReconciliation({
    ledgerRecord: {
      status: 'failed',
      startedAtMs: attemptStartMs,
      completedAtMs: attemptStartMs + 150,
      error: 'Validation failed before insert',
    },
    candidates: [unrelatedExisting],
    fingerprint,
    excludedIds: [existingSameNameId],
    attemptStartedAtMs: attemptStartMs,
  });
  assert.equal(failedDefinitive.status, 'definitely_not_created');
});

test('Migration 0023 SQL, SQL rollback/integration tests, upload architecture, and storefront gallery contracts', () => {
  const migrationSql = readProjectFile('supabase/migrations/0023_atomic_product_image_management.sql');
  const rollbackSql = readProjectFile('__tests__/0023_schema_rollback_test.sql');
  const integrationSql = readProjectFile('__tests__/0023_integration_test.sql');
  const actionsTs = readProjectFile('src/app/admin/(authenticated)/products/actions.ts');
  const clientTsx = readProjectFile('src/app/admin/(authenticated)/products/ProductsClient.tsx');
  const nextConfigTs = readProjectFile('next.config.ts');
  const detailTsx = readProjectFile('src/app/products/[slug]/ProductDetailClient.tsx');
  const cardTsx = readProjectFile('src/components/ProductCard.tsx');

  // Migration 0023 + synchronized SQL scripts use storage.objects.owner_id and immediate privilege verification
  for (const sql of [migrationSql, rollbackSql, integrationSql]) {
    assert.match(sql, /^BEGIN;/m);
    assert.match(sql, /column_name = 'owner_id'/i);
    assert.doesNotMatch(sql, /column_name = 'owner'/i);
    assert.match(sql, /SELECT o\.id, o\.bucket_id, o\.owner_id/i);
    assert.match(sql, /v_storage_obj\.owner_id IS DISTINCT FROM v_user_id::TEXT/i);
    assert.doesNotMatch(sql, /v_storage_obj\.owner\b/i);
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.replace_product_images\(/i);
    assert.match(sql, /SECURITY DEFINER\s+SET search_path = ''/i);
    assert.match(sql, /REVOKE ALL PRIVILEGES ON TABLE public\.product_images FROM PUBLIC, anon, authenticated;/i);
    assert.match(sql, /Privilege hardening failed: Direct write or TRUNCATE privileges remain/i);
    assert.match(sql, /has_any_column_privilege/i);
  }
  assert.ok(migrationSql.trim().endsWith('COMMIT;'));

  // SQL verification scripts end cleanly in ROLLBACK, never insert into storage.objects, and integration test uses valid PostgreSQL GUC + trigger check
  assert.ok(rollbackSql.trim().endsWith('ROLLBACK;'));
  assert.ok(integrationSql.trim().endsWith('ROLLBACK;'));
  assert.doesNotMatch(integrationSql, /INSERT INTO storage\.objects/i);
  assert.match(integrationSql, /test_0023_abort_mid_replacement/i);
  assert.match(integrationSql, /Simulated mid-replacement DB mutation failure/i);
  assert.match(integrationSql, /test\.phase0023_force_update_fail/);
  assert.doesNotMatch(integrationSql, /test\.0023_force_update_fail/);

  // Server action body size limit remains 6mb; no draft-* upload generation remains; creation ledger enforced
  assert.match(nextConfigTs, /bodySizeLimit:\s*['"]6mb['"]/);
  assert.match(actionsTs, /export async function uploadProductImageAction\(/);
  assert.match(actionsTs, /export async function attachProductImagesAction\(/);
  assert.match(actionsTs, /export async function reconcileCreatedProductAction\(/);
  assert.match(actionsTs, /__alexProductCreateAttempts/);
  assert.match(actionsTs, /resolveCreationReconciliation\(/);
  assert.match(actionsTs, /replaceProductImagesViaRpc\(/);
  assert.doesNotMatch(actionsTs, /draftSessionId/);
  assert.doesNotMatch(actionsTs, /image\/avif/i);

  // Client uses create-once + image recovery + reconciliation; never unlocks on missing rows while uncertain
  assert.match(clientTsx, /uploadProductImageAction/);
  assert.match(clientTsx, /attachProductImagesAction/);
  assert.match(clientTsx, /reconcileCreatedProductAction/);
  assert.match(clientTsx, /creationRequestId/);
  assert.match(clientTsx, /res\.status === 'definitely_not_created'/);
  assert.doesNotMatch(clientTsx, /Verified: no duplicate product was saved on the server/i);
  assert.match(clientTsx, /orchestrateProductSaveAndImages/);
  assert.match(clientTsx, /accept="image\/jpeg,image\/png,image\/webp"/);
  assert.match(clientTsx, /Retry Image Save Only/);
  assert.match(clientTsx, /Verify Saved Product/);
  assert.match(clientTsx, /Return to Products List/);
  assert.match(clientTsx, /Move image \$\{idx \+ 1\} up/);
  assert.match(clientTsx, /Move image \$\{idx \+ 1\} down/);
  assert.match(clientTsx, /isSubmittingRef\.current/);
  assert.doesNotMatch(clientTsx, /draftSessionId/);
  assert.doesNotMatch(clientTsx, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.doesNotMatch(clientTsx, /image\/avif/i);

  // Storefront gallery preserves primary image, thumbnail switching, alt text, and placeholder fallback
  assert.match(cardTsx, /product\.imageUrls\[0\]/);
  assert.match(detailTsx, /imagesList\[safeSelectedIndex\]/);
  assert.match(detailTsx, /thumbnail \$\{idx \+ 1\}/);
});
