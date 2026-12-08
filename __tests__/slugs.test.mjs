import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSlug } from '../src/utils/slug.ts';

test('slug generation utility', () => {
  assert.equal(generateSlug('Metal Keychains'), 'metal-keychains');
  assert.equal(generateSlug('  Multiple   Spaces  '), 'multiple-spaces');
  assert.equal(generateSlug('Café & Résumé!'), 'cafe-resume');
  assert.equal(generateSlug('!!!'), '');
  assert.equal(generateSlug(''), '');
});

test('slug collision and constraint violation mock simulation', async () => {
  // Simulate the retry logic from actions.ts for categories
  let dbCallCount = 0;

  const mockInsert = async (slug) => {
    dbCallCount++;
    if (slug === 'metal-keychain') {
      // Simulate slug collision
      return { error: { code: '23505', message: 'duplicate key value violates unique constraint "categories_slug_key"' } };
    }
    if (slug === 'metal-keychain-2') {
      // Simulate slug collision again
      return { error: { code: '23505', details: 'duplicate key value violates unique constraint "categories_slug_key"' } };
    }
    if (slug === 'metal-keychain-3') {
      // Simulate unrelated unique constraint violation (e.g. SKU if this was a product, or some other key)
      // The logic should NOT retry this, but fail immediately.
      return { error: { code: '23505', message: 'duplicate key value violates unique constraint "categories_title_key"' } };
    }
    return { data: { id: 'success-id' } };
  };

  const simulateCategorySave = async (title) => {
    let baseSlug = generateSlug(title);
    if (!baseSlug) baseSlug = 'category';
    let currentSlug = baseSlug;
    let suffix = 2;
    let inserted = false;
    let categoryId = null;
    const MAX_RETRIES = 10;

    while (!inserted && suffix <= MAX_RETRIES + 1) {
      const { data, error } = await mockInsert(currentSlug);

      if (error) {
        const isSlugConflict = error.code === '23505' && (
          error.message?.includes('categories_slug_key') ||
          error.details?.includes('categories_slug_key')
        );
        if (isSlugConflict) {
          currentSlug = `${baseSlug}-${suffix}`;
          suffix++;
        } else {
          return { error: error.message };
        }
      } else {
        categoryId = data.id;
        inserted = true;
      }
    }
    if (!inserted) {
      return { error: 'Could not generate a unique slug after maximum attempts. Please try a different title.' };
    }
    return { success: true, categoryId, finalSlug: currentSlug };
  };

  const res = await simulateCategorySave('Metal Keychain');

  // dbCallCount should be 3:
  // 1: 'metal-keychain' -> slug conflict
  // 2: 'metal-keychain-2' -> slug conflict
  // 3: 'metal-keychain-3' -> unrelated conflict -> returns error
  assert.equal(dbCallCount, 3);
  assert.equal(res.error, 'duplicate key value violates unique constraint "categories_title_key"');

  // Test successful resolution
  let dbCallCountSuccess = 0;
  const mockInsertSuccess = async (slug) => {
    dbCallCountSuccess++;
    if (slug === 'test-cat') return { error: { code: '23505', message: 'categories_slug_key' } };
    return { data: { id: 'success' } };
  };

  const simulateSuccess = async () => {
    let currentSlug = 'test-cat';
    let suffix = 2;
    while (suffix <= 11) {
      const { data, error } = await mockInsertSuccess(currentSlug);
      if (error) {
        if (error.code === '23505' && error.message?.includes('categories_slug_key')) {
          currentSlug = `test-cat-${suffix}`;
          suffix++;
        } else return { error: error.message };
      } else return { success: true, finalSlug: currentSlug };
    }
    return { error: 'exhausted' };
  };

  const successRes = await simulateSuccess();
  assert.equal(dbCallCountSuccess, 2);
  assert.equal(successRes.success, true);
  assert.equal(successRes.finalSlug, 'test-cat-2');
});

