import test from 'node:test';
import assert from 'node:assert/strict';

test('Product Info and Shipping Mock Test', async (t) => {
    // Mock the payload and validation that we added in actions.ts
    // Simple product with valid weight
    const validWeight = 100;
    const invalidWeight = -50;

    assert.doesNotThrow(() => {
        if (validWeight <= 0) throw new Error('Weight must be greater than 0.');
    });

    assert.throws(() => {
        if (invalidWeight <= 0) throw new Error('Weight must be greater than 0.');
    }, /Weight must be greater than 0/);

    const validDimensions = { l: 10, w: 10, h: 5 };
    const invalidDimensions1 = { l: 10, w: null, h: 5 }; // missing width

    const validateDims = (l, w, h) => {
        if ((l == null && (w != null || h != null)) ||
            (w == null && (l != null || h != null)) ||
            (h == null && (l != null || w != null))) {
            throw new Error('All three dimensions (length, width, height) must be provided together, or none at all.');
        }
        if (l != null && (l <= 0 || w <= 0 || h <= 0)) throw new Error('Dimensions must be greater than 0.');
    };

    assert.doesNotThrow(() => validateDims(validDimensions.l, validDimensions.w, validDimensions.h));

    assert.throws(() => validateDims(invalidDimensions1.l, invalidDimensions1.w, invalidDimensions1.h),
        /All three dimensions/);
});
