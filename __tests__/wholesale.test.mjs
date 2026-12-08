import test from 'node:test';
import assert from 'node:assert/strict';

test('Wholesale Quantity Calculations and Boundaries', async (t) => {
    const validateQuantity = (qty, moq, inc) => {
        if (qty < moq) throw new Error('Quantity below MOQ');
        if ((qty - moq) % inc !== 0) throw new Error('Invalid increment');
        return true;
    };

    assert.doesNotThrow(() => validateQuantity(10, 10, 5));
    assert.doesNotThrow(() => validateQuantity(15, 10, 5));
    assert.throws(() => validateQuantity(5, 10, 5), /Quantity below MOQ/);
    assert.throws(() => validateQuantity(12, 10, 5), /Invalid increment/);
});

test('Tier Pricing Calculation', async (t) => {
    const tiers = [
        { minQuantity: 10, unitPrice: 90 },
        { minQuantity: 50, unitPrice: 80 }
    ];
    const basePrice = 100;

    const getPrice = (qty) => {
        const applicableTier = [...tiers].sort((a, b) => b.minQuantity - a.minQuantity).find(tier => tier.minQuantity <= qty);
        return applicableTier ? applicableTier.unitPrice : basePrice;
    };

    assert.equal(getPrice(5), 100);
    assert.equal(getPrice(10), 90);
    assert.equal(getPrice(25), 90);
    assert.equal(getPrice(50), 80);
    assert.equal(getPrice(100), 80);
});
