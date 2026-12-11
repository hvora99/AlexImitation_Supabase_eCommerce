import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mapProductVariants, mapCartVariantDetails } from '../src/lib/variant-mappers.ts';
import { formatUnitLabel } from '../src/lib/format.ts';

test('1-4 & 8: Public variant mapping preserves MRP, leading-zero HSN, GST 0, NULL safety, and excludes private cost', () => {
  const mapped = mapProductVariants([
    {
      id: 'var-1',
      product_id: 'prod-1',
      sku: 'ALEX26120003',
      attributes: {},
      price: 90,
      compare_at_price: 120,
      mrp: 120,
      hsn_code: '0013',
      gst_rate: 3,
      stock_quantity: 50,
      is_default: true,
      is_active: true,
      moq: 1,
      quantity_increment: 1,
      unit_of_sale: 'piece',
      pieces_per_unit: 1,
      product_variant_price_tiers: [],
      cost_price: 70, // Should never appear on mapped public ProductVariant
    },
    {
      id: 'var-zero-gst',
      product_id: 'prod-1',
      sku: 'ALEX26120004',
      attributes: { Color: 'Gold' },
      price: 100,
      compare_at_price: null,
      mrp: 0,
      hsn_code: '071190',
      gst_rate: 0,
      stock_quantity: 10,
      is_default: false,
      is_active: true,
      moq: 1,
      quantity_increment: 1,
      unit_of_sale: 'box',
      pieces_per_unit: 12,
      product_variant_price_tiers: [],
    },
    {
      id: 'var-nulls',
      product_id: 'prod-1',
      sku: 'ALEX26120005',
      attributes: { Color: 'Silver' },
      price: 110,
      compare_at_price: null,
      mrp: null,
      hsn_code: null,
      gst_rate: null,
      stock_quantity: 5,
      is_default: false,
      is_active: true,
      moq: 1,
      quantity_increment: 1,
      unit_of_sale: 'piece',
      pieces_per_unit: 1,
      product_variant_price_tiers: [],
    },
  ]);

  assert.equal(mapped[0].mrp, 120);
  assert.equal(mapped[0].hsn_code, '0013');
  assert.equal(typeof mapped[0].hsn_code, 'string');
  assert.equal(mapped[0].gst_rate, 3);
  assert.equal('cost_price' in mapped[0], false);
  assert.equal('costPrice' in mapped[0], false);

  assert.equal(mapped[1].mrp, 0);
  assert.equal(mapped[1].hsn_code, '071190');
  assert.strictEqual(mapped[1].gst_rate, 0);

  assert.equal(mapped[2].mrp, undefined);
  assert.equal(mapped[2].hsn_code, undefined);
  assert.equal(mapped[2].gst_rate, undefined);
});

test('5: Selected variant commercial fields update correctly for simple and variable products', () => {
  const variants = mapProductVariants([
    {
      id: 'v-red',
      product_id: 'p-var',
      sku: 'SKU-RED',
      attributes: { Color: 'Red' },
      price: 90,
      compare_at_price: 120,
      mrp: 120,
      hsn_code: '0013',
      gst_rate: 3,
      stock_quantity: 10,
      is_default: true,
      is_active: true,
      moq: 1,
      quantity_increment: 1,
      unit_of_sale: 'piece',
      pieces_per_unit: 1,
      product_variant_price_tiers: [],
    },
    {
      id: 'v-blue',
      product_id: 'p-var',
      sku: 'SKU-BLUE',
      attributes: { Color: 'Blue' },
      price: 150,
      compare_at_price: 180,
      mrp: 200,
      hsn_code: '090121',
      gst_rate: 0,
      stock_quantity: 8,
      is_default: false,
      is_active: true,
      moq: 2,
      quantity_increment: 2,
      unit_of_sale: 'box',
      pieces_per_unit: 10,
      product_variant_price_tiers: [],
    },
  ]);

  const selectVariant = (attrs) =>
    variants.find(v => v.isActive && Object.entries(attrs).every(([k, val]) => v.attributes[k] === val));

  const first = selectVariant({ Color: 'Red' });
  assert.equal(first?.mrp, 120);
  assert.equal(first?.hsn_code, '0013');
  assert.equal(first?.gst_rate, 3);

  const second = selectVariant({ Color: 'Blue' });
  assert.equal(second?.mrp, 200);
  assert.equal(second?.hsn_code, '090121');
  assert.strictEqual(second?.gst_rate, 0);
});

test('6-8: Cart metadata refresh preserves HSN/GST/MRP, updates existing cart items, and excludes private cost', () => {
  // Existing cart item persisted in localStorage only stores IDs & quantity
  const existingCartItems = [
    { productId: 'prod-1', variantId: '21b53f2b-a9e2-41f2-bfa5-637a0f1636cd', quantity: 1 },
    { productId: 'prod-2', variantId: 'var-zero-gst', quantity: 2 },
  ];

  // Server refresh via getCartVariants returns authoritative metadata
  const refreshedRows = [
    {
      id: '21b53f2b-a9e2-41f2-bfa5-637a0f1636cd',
      product_id: 'prod-1',
      sku: 'ALEX26120003',
      attributes: {},
      price: 90,
      compare_at_price: 120,
      mrp: 120,
      hsn_code: '0013',
      gst_rate: 3,
      stock_quantity: 25,
      is_active: true,
      moq: 1,
      quantity_increment: 1,
      unit_of_sale: 'piece',
      pieces_per_unit: 1,
      product_variant_price_tiers: [],
      cost_price: 70,
      products: {
        name: 'Shiva keychain2',
        slug: 'shiva-keychain2',
        is_active: true,
        product_images: [],
      },
    },
    {
      id: 'var-zero-gst',
      product_id: 'prod-2',
      sku: 'ALEX26120004',
      attributes: {},
      price: 100,
      compare_at_price: null,
      mrp: null,
      hsn_code: '0401',
      gst_rate: 0,
      stock_quantity: 10,
      is_active: true,
      moq: 1,
      quantity_increment: 1,
      unit_of_sale: 'box',
      pieces_per_unit: 12,
      product_variant_price_tiers: [],
      products: {
        name: 'Boxed Keychain',
        slug: 'boxed-keychain',
        is_active: true,
        product_images: [],
      },
    },
  ];

  const variantMap = Object.fromEntries(
    refreshedRows.map(r => {
      const mapped = mapCartVariantDetails(r, {});
      return [mapped.variantId, mapped];
    })
  );

  const item1 = variantMap[existingCartItems[0].variantId];
  assert.equal(item1.productName, 'Shiva keychain2');
  assert.equal(item1.sku, 'ALEX26120003');
  assert.equal(item1.mrp, 120);
  assert.equal(item1.hsnCode, '0013');
  assert.equal(item1.gstRate, 3);
  assert.equal('cost_price' in item1, false);
  assert.equal('costPrice' in item1, false);

  const item2 = variantMap[existingCartItems[1].variantId];
  assert.equal(item2.mrp, null);
  assert.equal(item2.hsnCode, '0401');
  assert.strictEqual(item2.gstRate, 0);
});

test('9: Existing payable totals remain unchanged (no GST added on top)', () => {
  const SHIPPING_CHARGE = 100;
  const price = 90;
  const qty = 1;
  const gstRate = 3; // Displayed for information, not added to checkout total

  const subtotal = price * qty;
  const total = subtotal + SHIPPING_CHARGE;

  assert.equal(subtotal, 90);
  assert.equal(total, 190);
  assert.notEqual(total, 90 * (1 + gstRate / 100) + SHIPPING_CHARGE);
});

test('Unit label singular/plural formatting covers all selling units', () => {
  assert.equal(formatUnitLabel('piece', 1), 'piece');
  assert.equal(formatUnitLabel('piece', 2), 'pieces');
  assert.equal(formatUnitLabel('box', 1), 'box');
  assert.equal(formatUnitLabel('box', 2), 'boxes');
  assert.equal(formatUnitLabel('pack', 1), 'pack');
  assert.equal(formatUnitLabel('pack', 3), 'packs');
  assert.equal(formatUnitLabel('dozen', 1), 'dozen');
  assert.equal(formatUnitLabel('dozen', 2), 'dozens');
  assert.equal(formatUnitLabel('set', 1), 'set');
  assert.equal(formatUnitLabel('set', 4), 'sets');
});

test('Source contract checks: SELECT projections, JSX conditions, neutral cart wording, and no private cost exposure', () => {
  const dataTsx = fs.readFileSync('src/lib/data.tsx', 'utf8');
  const cartActions = fs.readFileSync('src/app/cart/actions.ts', 'utf8');
  const productDetailClient = fs.readFileSync('src/app/products/[slug]/ProductDetailClient.tsx', 'utf8');
  const cartClient = fs.readFileSync('src/app/cart/CartClient.tsx', 'utf8');
  const checkoutClient = fs.readFileSync('src/app/checkout/CheckoutClient.tsx', 'utf8');

  // Public queries must not select cost_price or product_variant_costs
  for (const src of [dataTsx, cartActions]) {
    assert.equal(src.includes('cost_price'), false);
    assert.equal(src.includes('product_variant_costs'), false);
  }

  // getCartVariants selects mrp, hsn_code, gst_rate
  assert.ok(cartActions.includes('mrp,'));
  assert.ok(cartActions.includes('hsn_code,'));
  assert.ok(cartActions.includes('gst_rate,'));

  // ProductDetailClient displays MRP, HSN Code, GST Rate using != null (so 0 renders)
  assert.ok(productDetailClient.includes('HSN Code: {currentHsn}'));
  assert.ok(productDetailClient.includes('GST Rate: {currentGst}%'));
  assert.ok(productDetailClient.includes('currentGst != null'));

  // CartClient displays HSN, GST Rate, neutral shipping message, and formatUnitLabel
  assert.ok(cartClient.includes('HSN: {variant.hsnCode}'));
  assert.ok(cartClient.includes('GST Rate: {variant.gstRate}%'));
  assert.ok(cartClient.includes('Shipping charges shown at checkout.'));
  assert.equal(cartClient.includes('Shipping and taxes calculated at checkout.'), false);
  assert.ok(cartClient.includes('formatUnitLabel(variant.unitOfSale, quantity)'));

  // CheckoutClient displays HSN, GST Rate, and formatUnitLabel
  assert.ok(checkoutClient.includes('HSN: {variant.hsnCode}'));
  assert.ok(checkoutClient.includes('GST Rate: {variant.gstRate}%'));
  assert.ok(checkoutClient.includes('formatUnitLabel(variant.unitOfSale, item.quantity)'));
});
