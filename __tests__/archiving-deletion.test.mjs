import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mapCartVariantDetails } from '../src/lib/variant-mappers.ts';
import {
  cleanupOrphanProductImages,
  isValidProductImageBucketPath,
  PRODUCT_IMAGES_BUCKET,
} from '../src/lib/product-image-cleanup.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

test('Migration 0021 SQL contracts: schema, locking, permissions, and safety guards', () => {
  const sql = readProjectFile('supabase/migrations/0021_product_archiving_and_safe_deletion.sql');

  // Transaction & schema extension
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);
  assert.match(sql, /ADD COLUMN archived_at TIMESTAMPTZ/i);
  assert.match(sql, /archived_at IS NULL OR is_active = false/i);
  assert.match(sql, /trg_prevent_activating_archived_product/i);

  // All 5 RPCs with SECURITY DEFINER, empty search_path, REVOKE anon, GRANT authenticated
  const rpcs = [
    { name: 'archive_product', createArgs: 'p_product_id UUID', grantArgs: 'UUID' },
    { name: 'restore_product', createArgs: 'p_product_id UUID', grantArgs: 'UUID' },
    { name: 'get_product_deletion_eligibility', createArgs: 'p_product_id UUID', grantArgs: 'UUID' },
    { name: 'get_products_deletion_eligibility', createArgs: 'p_product_ids UUID\\[\\]', grantArgs: 'UUID\\[\\]' },
    { name: 'delete_product_permanently', createArgs: 'p_product_id UUID', grantArgs: 'UUID' },
  ];
  for (const rpc of rpcs) {
    assert.match(sql, new RegExp(`CREATE OR REPLACE FUNCTION public\\.${rpc.name}\\(${rpc.createArgs}\\)`, 'i'));
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${rpc.name}\\(${rpc.grantArgs}\\) FROM PUBLIC, anon;`, 'i'));
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${rpc.name}\\(${rpc.grantArgs}\\) TO authenticated;`, 'i'));
  }

  // Deterministic parent-first & variant ID ordering FOR UPDATE locking
  assert.match(sql, /FROM public\.products[\s\S]*?FOR UPDATE/i);
  assert.match(sql, /FROM public\.product_variants[\s\S]*?ORDER BY id[\s\S]*?FOR UPDATE/i);

  // Archive rejects unresolved active reservations and does not write inventory_movements
  assert.match(sql, /inventory_reservations[\s\S]*?r\.status = 'active'/i);
  assert.doesNotMatch(sql, /INSERT INTO public\.inventory_movements/i);

  // Permanent deletion checks stock, movements, reservations, and order_items (ID + SKU snapshots)
  assert.match(sql, /FROM public\.inventory_movements/i);
  assert.match(sql, /FROM public\.inventory_reservations/i);
  assert.match(sql, /FROM public\.order_items[\s\S]*?product_sku_snapshot/i);
  assert.match(sql, /variant_sku_snapshot/i);

  // Orphan image filtering happens AFTER deleting parent product and excludes shared paths
  const deleteIdx = sql.indexOf('DELETE FROM public.products');
  const orphanFilterIdx = sql.indexOf('WHERE NOT EXISTS', deleteIdx);
  assert.ok(deleteIdx > 0, 'DELETE FROM public.products must exist');
  assert.ok(orphanFilterIdx > deleteIdx, 'Shared image filtering must run after deleting the product');

  // Must not weaken FKs or alter SKU counters
  assert.doesNotMatch(sql, /product_sku_counters/i);
  assert.doesNotMatch(sql, /DROP CONSTRAINT/i);
});

test('SQL test files 0021_schema_rollback_test.sql and 0021_integration_test.sql contracts', () => {
  const normalizeHeaderComment = (text) =>
    text
      .replace(/\r\n/g, '\n')
      .replace(/^BEGIN;\n(?:---[^\n]*\n|\n)*/m, 'BEGIN;\n')
      .trim();

  const migrationSql = normalizeHeaderComment(
    readProjectFile('supabase/migrations/0021_product_archiving_and_safe_deletion.sql')
  );
  const rollbackSql = normalizeHeaderComment(
    readProjectFile('__tests__/0021_schema_rollback_test.sql')
  );
  const integrationSql = readProjectFile('__tests__/0021_integration_test.sql').trim();

  assert.ok(migrationSql.endsWith('COMMIT;'));
  assert.ok(rollbackSql.endsWith('ROLLBACK;'));
  assert.equal(
    rollbackSql.slice(0, -'ROLLBACK;'.length),
    migrationSql.slice(0, -'COMMIT;'.length),
    '0021_schema_rollback_test.sql must match 0021 migration SQL statements except final ROLLBACK'
  );

  assert.match(integrationSql, /^--[\s\S]*?BEGIN;/m);
  assert.ok(integrationSql.endsWith('ROLLBACK;'));
  assert.doesNotMatch(integrationSql, /generate_next_sku/i);
  assert.doesNotMatch(integrationSql, /create_simple_product_with_variant_v4/i);
  assert.doesNotMatch(integrationSql, /save_variable_product_v4/i);

  // Confirm preservation checks after archive & restore and independent zero-stock released reservation test
  assert.match(integrationSql, /weight_g/i);
  assert.match(integrationSql, /product_variant_costs/i);
  assert.match(integrationSql, /product_variant_price_tiers/i);
  assert.match(integrationSql, /v_prod_zero_res_id/);
  assert.match(integrationSql, /released/);
});

test('mapCartVariantDetails treats archived products as unavailable (productActive = false)', () => {
  const baseRow = {
    id: 'var-1',
    product_id: 'prod-1',
    sku: 'ALEX26120001',
    attributes: {},
    price: 100,
    compare_at_price: null,
    mrp: 120,
    hsn_code: '9503',
    gst_rate: 18,
    stock_quantity: 10,
    is_active: true,
    moq: 1,
    quantity_increment: 1,
    unit_of_sale: 'piece',
    pieces_per_unit: 1,
    product_variant_price_tiers: [],
    products: {
      name: 'Keychain',
      slug: 'keychain',
      is_active: true,
      archived_at: null,
      product_images: [],
    },
  };

  assert.equal(mapCartVariantDetails(baseRow).productActive, true);

  const archivedRow = {
    ...baseRow,
    products: {
      ...baseRow.products,
      is_active: false,
      archived_at: '2026-12-10T00:00:00Z',
    },
  };
  assert.equal(mapCartVariantDetails(archivedRow).productActive, false);

  // Defense-in-depth even if is_active was true in a mocked row while archived_at is set
  const archivedEvenIfActiveFlagTrue = {
    ...baseRow,
    products: {
      ...baseRow.products,
      is_active: true,
      archived_at: '2026-12-10T00:00:00Z',
    },
  };
  assert.equal(mapCartVariantDetails(archivedEvenIfActiveFlagTrue).productActive, false);
});

test('Storefront data queries and sitemap exclude archived products', () => {
  const dataTsx = readProjectFile('src/lib/data.tsx');
  const archivedNullMatches = dataTsx.match(/\.is\('archived_at',\s*null\)/g) || [];
  assert.equal(archivedNullMatches.length, 3, 'All 3 storefront product queries must filter archived_at IS NULL');

  const sitemapTs = readProjectFile('src/app/sitemap.ts');
  assert.match(sitemapTs, /\.is\('archived_at',\s*null\)/);

  const cartActionsTs = readProjectFile('src/app/cart/actions.ts');
  assert.match(cartActionsTs, /archived_at/);
});

test('Admin product actions enforce server-side RPCs, safe storage cleanup, and no client paths', () => {
  const actionsTs = readProjectFile('src/app/admin/(authenticated)/products/actions.ts');

  assert.match(actionsTs, /export async function archiveProductAction\(productId: string\)/);
  assert.match(actionsTs, /export async function restoreProductAction\(productId: string\)/);
  assert.match(actionsTs, /export async function permanentlyDeleteProductAction\(productId: string\)/);

  // Uses RPCs and trusted DB orphan_image_paths after deletion via hardened cleanup helper
  assert.match(actionsTs, /rpc\('archive_product'/);
  assert.match(actionsTs, /rpc\('restore_product'/);
  assert.match(actionsTs, /rpc\('delete_product_permanently'/);
  assert.match(actionsTs, /data\?\.orphan_image_paths/);
  assert.match(actionsTs, /cleanupOrphanProductImages/);

  // Safe cleanup calls in permanentlyDeleteProductAction must default to conservative retention
  assert.match(actionsTs, /concurrentAttachmentSafetyEstablished:\s*false/);
  // Save product guards against activating archived product
  assert.match(actionsTs, /Archived products cannot be activated/);
});

test('cleanupOrphanProductImages enforces conservative default retention and validates paths before verified removal', async () => {
  // Bucket path validation
  assert.equal(isValidProductImageBucketPath('prod-1/170000_0_keychain.jpg'), true);
  assert.equal(isValidProductImageBucketPath('https://example.com/img.jpg'), false);
  assert.equal(isValidProductImageBucketPath('category-images/cat-1/img.jpg'), false);
  assert.equal(isValidProductImageBucketPath('product-images/prod-1/img.jpg'), false);
  assert.equal(isValidProductImageBucketPath('../secret/img.jpg'), false);
  assert.equal(isValidProductImageBucketPath('/prod-1/img.jpg'), false);

  // 0. Conservative default (concurrentAttachmentSafetyEstablished omitted/false): retains Storage object with non-fatal warning
  let removeCalledConservatively = false;
  const resConservative = await cleanupOrphanProductImages({
    productId: 'prod-1',
    candidatePaths: ['prod-1/a.jpg'],
    supabase: {
      from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }),
      storage: {
        from: () => ({
          remove: async () => {
            removeCalledConservatively = true;
            return { error: null };
          },
        }),
      },
    },
  });
  assert.equal(removeCalledConservatively, false);
  assert.equal(resConservative.imageCleanupSuccess, false);
  assert.match(resConservative.warning || '', /retained in storage/i);

  // 1. Verified concurrency happy path: recheck passes with no remaining references -> removes from product-images
  const removedCalls = [];
  const resOk = await cleanupOrphanProductImages({
    productId: 'prod-1',
    candidatePaths: ['prod-1/a.jpg', 'prod-1/a.jpg'],
    concurrentAttachmentSafetyEstablished: true,
    supabase: {
      from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }),
      storage: {
        from: (bucket) => ({
          remove: async (paths) => {
            removedCalls.push({ bucket, paths });
            return { error: null };
          },
        }),
      },
    },
  });
  assert.equal(resOk.imageCleanupSuccess, true);
  assert.equal(resOk.warning, undefined);
  assert.deepEqual(removedCalls, [{ bucket: PRODUCT_IMAGES_BUCKET, paths: ['prod-1/a.jpg'] }]);

  // 2. DB reference recheck fails -> skips storage removal completely and warns
  let removeCalledOnRefFail = false;
  const resRefFail = await cleanupOrphanProductImages({
    productId: 'prod-1',
    candidatePaths: ['prod-1/a.jpg'],
    concurrentAttachmentSafetyEstablished: true,
    supabase: {
      from: () => ({ select: () => ({ in: async () => ({ data: null, error: { message: 'db timeout' } }) }) }),
      storage: {
        from: () => ({
          remove: async () => {
            removeCalledOnRefFail = true;
            return { error: null };
          },
        }),
      },
    },
  });
  assert.equal(removeCalledOnRefFail, false);
  assert.equal(resRefFail.imageCleanupSuccess, false);
  assert.match(resRefFail.warning || '', /retained/i);

  // 3. Concurrent reference detected on recheck -> retains referenced path, removes only safe orphan, warns
  const concurrentRemoved = [];
  const resConcurrent = await cleanupOrphanProductImages({
    productId: 'prod-1',
    candidatePaths: ['prod-1/shared-now.jpg', 'prod-1/truly-orphan.jpg'],
    concurrentAttachmentSafetyEstablished: true,
    supabase: {
      from: () => ({ select: () => ({ in: async () => ({ data: [{ url: 'prod-1/shared-now.jpg' }], error: null }) }) }),
      storage: {
        from: (bucket) => ({
          remove: async (paths) => {
            concurrentRemoved.push({ bucket, paths });
            return { error: null };
          },
        }),
      },
    },
  });
  assert.deepEqual(concurrentRemoved, [{ bucket: PRODUCT_IMAGES_BUCKET, paths: ['prod-1/truly-orphan.jpg'] }]);
  assert.equal(resConcurrent.imageCleanupSuccess, false);
  assert.match(resConcurrent.warning || '', /retained/i);

  // 4. Invalid / foreign bucket path -> skipped and retained with warning
  let removeCalledOnForeignBucket = false;
  const resForeign = await cleanupOrphanProductImages({
    productId: 'prod-1',
    candidatePaths: ['category-images/cat-1/img.jpg'],
    supabase: {
      from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }),
      storage: {
        from: () => ({
          remove: async () => {
            removeCalledOnForeignBucket = true;
            return { error: null };
          },
        }),
      },
    },
  });
  assert.equal(removeCalledOnForeignBucket, false);
  assert.equal(resForeign.imageCleanupSuccess, false);
  assert.match(resForeign.warning || '', /product-images bucket/i);

  // 5. Storage remove failure -> imageCleanupSuccess = false with warning
  const resStorageErr = await cleanupOrphanProductImages({
    productId: 'prod-1',
    candidatePaths: ['prod-1/a.jpg'],
    concurrentAttachmentSafetyEstablished: true,
    supabase: {
      from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }),
      storage: {
        from: () => ({
          remove: async () => ({ error: { message: 'storage unavailable' } }),
        }),
      },
    },
  });
  assert.equal(resStorageErr.imageCleanupSuccess, false);
  assert.match(resStorageErr.warning || '', /storage failed/i);
});

test('Admin ProductsClient excludes archived by default, provides Archived filter, eligibility info, and distinct dialogs', () => {
  const clientTsx = readProjectFile('src/app/admin/(authenticated)/products/ProductsClient.tsx');

  assert.match(clientTsx, /<option value="archived">Archived<\/option>/);
  assert.match(clientTsx, /filterStatus === 'archived'\s*\?\s*isArchived\s*:\s*!isArchived/);
  assert.match(clientTsx, /Archive Product \(Reversible\)/);
  assert.match(clientTsx, /Permanently Delete Product \(Irreversible\)/);
  assert.match(clientTsx, /Cannot delete permanently:/);
  assert.match(clientTsx, /disabled=\{Boolean\(editingProduct\?\.archived_at\)\}/);
  assert.match(clientTsx, /const isMutating = isPending \|\| mutatingProductId !== null;/);
});
