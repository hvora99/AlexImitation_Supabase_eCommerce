import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  calculateShippingPreview,
  evaluateIdempotentReplayPaymentSafety,
  formatWeightGrams,
  parseAcknowledgedReplayOrder,
  parseShippingQuoteFromRpc,
  toConfirmedQuotePayload,
  validateShippingSettingsInput,
} from '../src/lib/shipping.ts';
import { mapCartVariantDetails } from '../src/lib/variant-mappers.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

test('Migration 0022 SQL contracts: singleton settings, calculation, permissions, and checkout integration', () => {
  const sql = readProjectFile('supabase/migrations/0022_weight_based_shipping.sql');

  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);
  assert.match(sql, /CREATE TABLE public\.shipping_settings/i);
  assert.match(sql, /id INTEGER PRIMARY KEY DEFAULT 1 CHECK \(id = 1\)/i);
  assert.match(sql, /VALUES\s*\(\s*1,\s*'fixed',\s*100\.00,\s*NULL,\s*NULL,\s*NULL,\s*1\s*\)/is);
  assert.match(sql, /ADD COLUMN shipping_snapshot JSONB/i);

  // Security & restrictive permissions
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /REVOKE ALL PRIVILEGES ON TABLE public\.shipping_settings FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.update_shipping_settings[\s\S]*?FROM PUBLIC, anon;/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.compute_shipping_quote\(JSONB\) FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.get_shipping_quote\(JSONB\) TO anon, authenticated, service_role;/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.initiate_checkout_v2[\s\S]*?FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.initiate_checkout_v2[\s\S]*?TO service_role;/i);

  // Optimistic version concurrency check
  assert.match(sql, /v_settings\.config_version IS DISTINCT FROM p_expected_version/i);
  assert.match(sql, /config_version = v_settings\.config_version \+ 1/i);

  // Shared calculation used by both get_shipping_quote and initiate_checkout_v2
  assert.match(sql, /RETURN public\.compute_shipping_quote\(p_items\);/i);
  assert.match(sql, /v_quote := public\.compute_shipping_quote\(v_items\);/i);

  // Weight is never multiplied by pieces_per_unit
  assert.match(sql, /v_line_weight_g := v_variant\.weight_g \* v_line\.quantity;/i);
  assert.doesNotMatch(sql, /weight_g\s*\*[\s\S]{0,40}pieces_per_unit|pieces_per_unit\s*\*[\s\S]{0,40}weight_g/i);

  // Idempotent replay happens BEFORE quote confirmation & recalculation
  const replayIdx = sql.indexOf('SELECT o.* INTO v_order');
  const quoteCheckIdx = sql.indexOf('IF (v_quote->>\'config_version\')');
  assert.ok(replayIdx > 0 && quoteCheckIdx > replayIdx);

  // PostgreSQL GREATEST syntax & public quotation privacy (no product_name/sku on unavailable items)
  assert.match(sql, /\bGREATEST\s*\(\s*0::NUMERIC/i);
  assert.doesNotMatch(sql, /pg_catalog\.greatest/i);
  const unavailableBlock = sql.match(/v_unavailable_items\s*:=\s*v_unavailable_items\s*\|\|\s*pg_catalog\.jsonb_build_object\(([\s\S]*?)\);/);
  assert.ok(unavailableBlock, 'Expected v_unavailable_items jsonb_build_object block');
  assert.doesNotMatch(unavailableBlock[1], /product_name|sku/i);

  // Legacy 5-arg initiate_checkout blocks bypassing quote confirmation and preserves validation checks
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.initiate_checkout\(/i);
  assert.match(sql, /Checkout quote confirmation is required\./i);
  const legacyStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.initiate_checkout(');
  const legacySql = sql.slice(legacyStart);
  assert.match(legacySql, /Conflicting product IDs for the same variant\./);
  assert.match(legacySql, /Aggregated quantity exceeds the per-variant limit\./);
});

test('SQL test files 0022_schema_rollback_test.sql and 0022_integration_test.sql contracts', () => {
  const stripCommentsAndNormalize = (text) =>
    text
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
      .trim();
  const migrationSql = stripCommentsAndNormalize(readProjectFile('supabase/migrations/0022_weight_based_shipping.sql'));
  const rollbackSql = stripCommentsAndNormalize(readProjectFile('__tests__/0022_schema_rollback_test.sql'));
  const integrationSql = readProjectFile('__tests__/0022_integration_test.sql');

  assert.ok(migrationSql.endsWith('COMMIT;'));
  assert.ok(rollbackSql.endsWith('ROLLBACK;'));
  assert.equal(
    rollbackSql.slice(0, -'ROLLBACK;'.length).trim(),
    migrationSql.slice(0, -'COMMIT;'.length).trim(),
    '0022_schema_rollback_test.sql must match 0022 migration statements except final ROLLBACK'
  );

  assert.ok(integrationSql.trim().endsWith('ROLLBACK;'));
  assert.doesNotMatch(integrationSql, /pg_catalog\.greatest/i);
  assert.doesNotMatch(integrationSql, /generate_next_sku/i);
  assert.doesNotMatch(integrationSql, /create_simple_product_with_variant/i);
  assert.match(integrationSql, /5000, 10, 420\.00/);
  assert.match(integrationSql, /TEST-0022-NW-1/);
  assert.match(integrationSql, /v_hist_order_id/);
  assert.match(integrationSql, /v_customer_id,\s*'confirmed',\s*'captured'/);
  assert.doesNotMatch(integrationSql, /v_customer_id,\s*'paid'/);
});

test('calculateShippingPreview computes fixed and weight-based slab boundary rates accurately', () => {
  const fixed = calculateShippingPreview({
    shippingMode: 'fixed',
    fixedCharge: 100,
    weightSlabG: 500,
    firstSlabCharge: 60,
    additionalSlabCharge: 40,
    totalWeightG: 5000,
  });
  assert.deepEqual(fixed, { valid: true, slabCount: null, shippingCharge: 100 });

  const cases = [
    [100, 1, 60],
    [500, 1, 60],
    [501, 2, 100],
    [1000, 2, 100],
    [1001, 3, 140],
    [1500, 3, 140],
    [2000, 4, 180],
    [5000, 10, 420],
  ];

  for (const [weightG, expectedSlabs, expectedCharge] of cases) {
    const res = calculateShippingPreview({
      shippingMode: 'weight_based',
      fixedCharge: 100,
      weightSlabG: 500,
      firstSlabCharge: 60,
      additionalSlabCharge: 40,
      totalWeightG: weightG,
    });
    assert.deepEqual(res, {
      valid: true,
      slabCount: expectedSlabs,
      shippingCharge: expectedCharge,
    });
  }

  // Decimal slab exactness (no floating point drift on 0.6 / 0.3)
  assert.deepEqual(
    calculateShippingPreview({
      shippingMode: 'weight_based',
      fixedCharge: 100,
      weightSlabG: 0.3,
      firstSlabCharge: 60,
      additionalSlabCharge: 40,
      totalWeightG: 0.6,
    }),
    { valid: true, slabCount: 2, shippingCharge: 100 }
  );
});

test('validateShippingSettingsInput rejects invalid rates and incomplete weight_based config', () => {
  const badWeightMode = validateShippingSettingsInput({
    shippingMode: 'weight_based',
    fixedChargeRaw: '100.00',
    weightSlabGRaw: '',
    firstSlabChargeRaw: '60',
    additionalSlabChargeRaw: '40',
  });
  assert.ok(badWeightMode.errors.weightSlabG);

  const badNegAndPrecision = validateShippingSettingsInput({
    shippingMode: 'weight_based',
    fixedChargeRaw: '-1',
    weightSlabGRaw: '0',
    firstSlabChargeRaw: '60.123',
    additionalSlabChargeRaw: '40.5',
  });
  assert.ok(badNegAndPrecision.errors.fixedCharge);
  assert.ok(badNegAndPrecision.errors.weightSlabG);
  assert.ok(badNegAndPrecision.errors.firstSlabCharge);
  assert.equal(badNegAndPrecision.errors.additionalSlabCharge, undefined);

  const validWeightMode = validateShippingSettingsInput({
    shippingMode: 'weight_based',
    fixedChargeRaw: '100',
    weightSlabGRaw: '500',
    firstSlabChargeRaw: '60',
    additionalSlabChargeRaw: '40',
  });
  assert.deepEqual(validWeightMode.errors, {});
  assert.deepEqual(validWeightMode.parsed, {
    shippingMode: 'weight_based',
    fixedCharge: 100,
    weightSlabG: 500,
    firstSlabCharge: 60,
    additionalSlabCharge: 40,
  });
});

test('parseShippingQuoteFromRpc and toConfirmedQuotePayload reject empty and unavailable quotes', () => {
  const emptyQuote = parseShippingQuoteFromRpc({
    quote_available: false,
    is_empty: true,
    shipping_mode: 'fixed',
    config_version: 1,
    total_weight_g: 0,
    weight_complete: true,
    shipping_charge: null,
    total_amount: null,
    error_message: 'Your cart is empty.',
  });
  assert.equal(emptyQuote.quoteAvailable, false);
  assert.equal(emptyQuote.isEmpty, true);
  assert.equal(toConfirmedQuotePayload(emptyQuote), null);

  const missingWeightQuote = parseShippingQuoteFromRpc({
    quote_available: false,
    is_empty: false,
    shipping_mode: 'weight_based',
    config_version: 2,
    weight_complete: false,
    shipping_charge: null,
    total_amount: null,
    missing_weight_items: [{ product_id: 'p1', variant_id: 'v1', product_name: 'Keychain', sku: 'SKU-1' }],
    error_message: 'Shipping calculation unavailable',
  });
  assert.equal(toConfirmedQuotePayload(missingWeightQuote), null);
  assert.equal(missingWeightQuote.missingWeightItems.length, 1);

  const validQuote = parseShippingQuoteFromRpc({
    quote_available: true,
    is_empty: false,
    shipping_mode: 'weight_based',
    config_version: 2,
    weight_slab_g: 500,
    first_slab_charge: 60,
    additional_slab_charge: 40,
    slab_count: 3,
    total_weight_g: 1001,
    weight_complete: true,
    subtotal_amount: 810,
    shipping_charge: 140,
    total_amount: 950,
    quote_hash: 'abc123',
  });
  assert.deepEqual(toConfirmedQuotePayload(validQuote), {
    config_version: 2,
    shipping_charge: 140,
    subtotal_amount: 810,
    total_amount: 950,
    quote_hash: 'abc123',
  });
  assert.equal(formatWeightGrams(1001), '1,001 g (1.001 kg)');
});

test('mapCartVariantDetails preserves positive selling-unit weightG without multiplying by piecesPerUnit', () => {
  const mapped = mapCartVariantDetails({
    id: 'var-1',
    product_id: 'prod-1',
    sku: 'SKU-1',
    attributes: {},
    price: 200,
    compare_at_price: null,
    mrp: null,
    hsn_code: null,
    gst_rate: null,
    stock_quantity: 10,
    is_active: true,
    moq: 1,
    quantity_increment: 1,
    unit_of_sale: 'dozen',
    pieces_per_unit: 12,
    weight_g: 250,
    product_variant_price_tiers: [],
    products: { name: 'Keychain', slug: 'keychain', is_active: true, archived_at: null, product_images: [] },
  });
  assert.equal(mapped.weightG, 250);
  assert.equal(mapped.piecesPerUnit, 12);
});

test('Cart, Checkout, and Admin Shipping integration contracts', () => {
  const cartClient = readProjectFile('src/app/cart/CartClient.tsx');
  const checkoutClient = readProjectFile('src/app/checkout/CheckoutClient.tsx');
  const checkoutActions = readProjectFile('src/app/checkout/actions.ts');
  const adminSidebar = readProjectFile('src/app/admin/components/AdminSidebar.tsx');

  // Stale async quote sequence protection in both CartClient and CheckoutClient
  assert.match(cartClient, /quoteSeqRef\.current/);
  assert.match(cartClient, /getShippingQuoteAction/);
  assert.match(checkoutClient, /quoteSeqRef\.current/);
  assert.match(checkoutClient, /getShippingQuoteAction/);

  // CheckoutClient no longer hardcodes SHIPPING_CHARGE and submits confirmedQuote
  assert.doesNotMatch(checkoutClient, /SHIPPING_CHARGE/);
  assert.match(checkoutClient, /name="confirmedQuote"/);
  assert.match(checkoutClient, /quoteChanged/);

  // Checkout server action enforces confirmedQuote & calls initiate_checkout_v2 via service_role admin client
  assert.match(checkoutActions, /initiate_checkout_v2/);
  assert.match(checkoutActions, /supabaseAdmin\.rpc\('initiate_checkout_v2'/);
  assert.match(checkoutActions, /p_expected_quote:\s*confirmedQuote/);
  assert.match(checkoutActions, /quoteChanged:\s*true/);

  // Admin sidebar exposes Shipping Settings link
  assert.match(adminSidebar, /\/admin\/shipping/);
});

test('Idempotent payment safety: blocks silent Razorpay launch when replayed totals differ and requires explicit review', () => {
  const confirmedQuote = {
    config_version: 2,
    shipping_charge: 140,
    subtotal_amount: 810,
    total_amount: 950,
    quote_hash: 'hash-v2',
  };

  // Fresh order creation is allowed directly
  assert.deepEqual(
    evaluateIdempotentReplayPaymentSafety({
      rpcData: {
        replayed: false,
        order_id: 'ord-1',
        status: 'pending',
        subtotal_amount: 810,
        shipping_charge: 140,
        total_amount: 950,
      },
      confirmedQuote,
      acknowledgedReplay: null,
    }),
    { allowed: true }
  );

  // Replay with identical persisted totals is allowed
  assert.deepEqual(
    evaluateIdempotentReplayPaymentSafety({
      rpcData: {
        replayed: true,
        order_id: 'ord-1',
        status: 'pending',
        subtotal_amount: 810,
        shipping_charge: 140,
        total_amount: 950,
      },
      confirmedQuote,
      acknowledgedReplay: null,
    }),
    { allowed: true }
  );

  // Replay with different persisted totals (e.g. fixed ₹100 / ₹910 total vs confirmed ₹140 / ₹950 total) MUST require explicit review
  const mismatch = evaluateIdempotentReplayPaymentSafety({
    rpcData: {
      replayed: true,
      order_id: 'ord-1',
      status: 'pending',
      subtotal_amount: 810,
      shipping_charge: 100,
      total_amount: 910,
      expires_at: '2026-12-10T11:00:00Z',
    },
    confirmedQuote,
    acknowledgedReplay: null,
  });
  assert.equal(mismatch.allowed, false);
  assert.equal(mismatch.replayConfirmationRequired, true);
  assert.deepEqual(mismatch.replayedOrder, {
    orderId: 'ord-1',
    status: 'pending',
    subtotalAmount: 810,
    shippingCharge: 100,
    totalAmount: 910,
    expiresAt: '2026-12-10T11:00:00Z',
  });

  // Tampered or mismatched acknowledgment must still be blocked
  const tamperedAck = evaluateIdempotentReplayPaymentSafety({
    rpcData: {
      replayed: true,
      order_id: 'ord-1',
      status: 'pending',
      subtotal_amount: 810,
      shipping_charge: 100,
      total_amount: 910,
    },
    confirmedQuote,
    acknowledgedReplay: {
      order_id: 'ord-1',
      subtotal_amount: 810,
      shipping_charge: 140,
      total_amount: 950,
    },
  });
  assert.equal(tamperedAck.allowed, false);
  assert.equal(tamperedAck.replayConfirmationRequired, true);

  // Explicit confirmation matching persisted order_id and amounts unlocks payment for the existing order
  const validAck = parseAcknowledgedReplayOrder(
    JSON.stringify({
      order_id: 'ord-1',
      subtotal_amount: 810,
      shipping_charge: 100,
      total_amount: 910,
    })
  );
  assert.deepEqual(
    evaluateIdempotentReplayPaymentSafety({
      rpcData: {
        replayed: true,
        order_id: 'ord-1',
        status: 'pending',
        subtotal_amount: 810,
        shipping_charge: 100,
        total_amount: 910,
      },
      confirmedQuote,
      acknowledgedReplay: validAck,
    }),
    { allowed: true }
  );

  // Non-pending replayed orders (e.g. expired) cannot proceed to Razorpay
  const expiredReplay = evaluateIdempotentReplayPaymentSafety({
    rpcData: {
      replayed: true,
      order_id: 'ord-1',
      status: 'expired',
      subtotal_amount: 810,
      shipping_charge: 100,
      total_amount: 910,
    },
    confirmedQuote,
    acknowledgedReplay: validAck,
  });
  assert.equal(expiredReplay.allowed, false);
  assert.equal(expiredReplay.replayConfirmationRequired, false);

  // Source wiring checks: evaluateIdempotentReplayPaymentSafety executes BEFORE claim_razorpay_order_initialization
  const checkoutActions = readProjectFile('src/app/checkout/actions.ts');
  const checkoutClient = readProjectFile('src/app/checkout/CheckoutClient.tsx');
  const safetyIdx = checkoutActions.indexOf('evaluateIdempotentReplayPaymentSafety');
  const claimIdx = checkoutActions.indexOf('claim_razorpay_order_initialization');
  assert.ok(safetyIdx > 0 && claimIdx > safetyIdx, 'Replay safety check must precede Razorpay claim');
  assert.match(checkoutClient, /replayedOrderReview/);
  assert.match(checkoutClient, /replayConfirmed/);
  assert.match(checkoutClient, /name="acknowledgedReplayOrder"/);

  // Public quotation privacy: unavailableItems parser does not expose productName or sku
  const parsedPrivacy = parseShippingQuoteFromRpc({
    quote_available: false,
    is_empty: false,
    unavailable_items: [{ product_id: 'p1', variant_id: 'v1', message: 'Unavailable Product' }],
  });
  assert.deepEqual(parsedPrivacy.unavailableItems, [
    { productId: 'p1', variantId: 'v1', message: 'Unavailable Product' },
  ]);
});
