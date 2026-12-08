import test from 'node:test';
import assert from 'node:assert/strict';

test('Safe Category Deletion Management logic', async () => {
    // We mock the DB layer checks for deleteCategory logic

    const mockSupabase = {
        productsCount: 0,
        deleteError: null,
        imgRemoved: false,
        from: (table) => {
            if (table === 'products') {
                return {
                    select: () => ({
                        eq: async (col, val) => ({
                            count: mockSupabase.productsCount,
                            error: null
                        })
                    })
                };
            }
            if (table === 'categories') {
                return {
                    delete: () => ({
                        eq: () => ({
                            select: () => ({
                                single: async () => ({
                                    data: mockSupabase.deleteError ? null : { id: 'some-id', image_path: 'some/path.jpg' },
                                    error: mockSupabase.deleteError
                                })
                            })
                        })
                    })
                };
            }
        },
        storage: {
            from: () => ({
                remove: async () => {
                    mockSupabase.imgRemoved = true;
                    return { error: null };
                }
            })
        }
    };

    const deleteCategorySimulation = async (id) => {
        // count products
        const { count } = await mockSupabase.from('products').select().eq('category_id', id);
        if (count > 0) return { error: `Cannot delete category. It contains ${count} product(s).` };

        // delete record and select
        const { data: deletedCategory, error: delErr } = await mockSupabase.from('categories').delete().eq().select().single();
        if (delErr) {
            if (delErr.code === '23503') return { error: 'Database restriction: Cannot delete category containing products.' };
            return { error: delErr.message };
        }
        if (!deletedCategory || !deletedCategory.id) {
           return { error: 'Category not found or already deleted.' };
        }

        if (deletedCategory.image_path) {
            await mockSupabase.storage.from('cat').remove();
        }
        return { success: true };
    };

    // Scenario 1: Category with 1 product
    mockSupabase.productsCount = 1;
    mockSupabase.imgRemoved = false;
    let res = await deleteCategorySimulation('cat-1');
    assert.match(res.error, /Cannot delete category/);
    assert.equal(mockSupabase.imgRemoved, false);

    // Scenario 2: Category with 0 products, deletion succeeds
    mockSupabase.productsCount = 0;
    res = await deleteCategorySimulation('cat-2');
    assert.equal(res.success, true);
    assert.equal(mockSupabase.imgRemoved, true);

    // Scenario 3: Category with 0 products, DB restriction hits (concurrent add)
    mockSupabase.imgRemoved = false;
    mockSupabase.deleteError = { code: '23503' };
    res = await deleteCategorySimulation('cat-3');
    assert.match(res.error, /Database restriction/);
    assert.equal(mockSupabase.imgRemoved, false);
});
