'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useCart } from '@/context/CartContext';
import { getCartVariants, getShippingQuoteAction, CartVariantDetails, type ShippingQuote } from './actions';
import { formatCurrency, formatUnitLabel } from '@/lib/format';
import { formatWeightGrams } from '@/lib/shipping';

export default function CartClient() {
  const { cartItems, updateQuantity, removeFromCart, isHydrated, migrationMessages, clearMigrationMessages, reconcileCart } = useCart();
  const [variants, setVariants] = useState<Record<string, CartVariantDetails>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [shippingQuote, setShippingQuote] = useState<ShippingQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const quoteSeqRef = useRef(0);

  useEffect(() => {
    async function loadVariants() {
      if (!isHydrated) return;
      if (cartItems.length === 0) {
        setLoading(false);
        return;
      }

      setLoading(true);
      const ids = cartItems.map(item => item.variantId);

      try {
        const { data, error: fetchError } = await getCartVariants(ids);
        if (fetchError) {
          setError(fetchError);
        } else {
          const variantMap: Record<string, CartVariantDetails> = {};
          data.forEach(v => {
            variantMap[v.variantId] = v;
          });
          setVariants(variantMap);

          let needsUpdate = false;
          const reconciledItems: typeof cartItems = [];
          const reconciliationMessages: string[] = [];

          for (const item of cartItems) {
            const variant = variantMap[item.variantId];
            if (!variant || !variant.productActive || !variant.variantActive) {
              needsUpdate = true;
              reconciliationMessages.push(`An item in your cart is no longer available and was removed.`);
            } else if (variant.stockQuantity < 1) {
              needsUpdate = true;
              reconciliationMessages.push(`${variant.productName} is out of stock and was removed.`);
            } else if (item.quantity > variant.stockQuantity) {
              needsUpdate = true;
              reconciliationMessages.push(`Quantity for ${variant.productName} was reduced to ${variant.stockQuantity} due to stock limits.`);
              reconciledItems.push({ ...item, quantity: variant.stockQuantity });
            } else {
              reconciledItems.push(item);
            }
          }

          if (needsUpdate) {
            reconcileCart(reconciledItems, reconciliationMessages);
          }
        }
      } catch (err: unknown) {
        console.error(err);
        setError('Failed to load cart products.');
      } finally {
        setLoading(false);
      }
    }

    loadVariants();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHydrated]); // Deliberately omit cartItems to prevent infinite loops during reconciliation.
  // Reconciliation only needs to happen on mount/hydration or when crossing pages, not on every local + button click since local context already limits it.

  const quotableItems = useMemo(() => {
    if (!isHydrated || loading || error) return [];
    const list: Array<{ productId: string; variantId: string; quantity: number }> = [];
    for (const item of cartItems) {
      const variant = variants[item.variantId];
      if (!variant || !variant.productActive || !variant.variantActive) continue;
      if (variant.stockQuantity < variant.moq) continue;

      let effectiveQuantity = item.quantity;
      if (effectiveQuantity < variant.moq) effectiveQuantity = variant.moq;
      if (effectiveQuantity > variant.stockQuantity) {
        effectiveQuantity =
          variant.stockQuantity - ((variant.stockQuantity - variant.moq) % variant.quantityIncrement);
      } else if ((effectiveQuantity - variant.moq) % variant.quantityIncrement !== 0) {
        effectiveQuantity =
          variant.moq +
          Math.floor((effectiveQuantity - variant.moq) / variant.quantityIncrement) * variant.quantityIncrement;
      }

      if (effectiveQuantity > 0) {
        list.push({
          productId: variant.productId,
          variantId: item.variantId,
          quantity: effectiveQuantity,
        });
      }
    }
    return list;
  }, [cartItems, variants, isHydrated, loading, error]);

  useEffect(() => {
    if (!isHydrated || loading || error) return;

    const reqId = ++quoteSeqRef.current;

    async function fetchQuote() {
      await Promise.resolve();
      if (reqId !== quoteSeqRef.current) return;

      if (cartItems.length === 0 || quotableItems.length === 0) {
        setShippingQuote(null);
        setQuoteError(null);
        setQuoteLoading(false);
        return;
      }

      setQuoteLoading(true);
      setQuoteError(null);

      try {
        const { data, error: qError } = await getShippingQuoteAction(quotableItems);
        if (reqId !== quoteSeqRef.current) return;
        if (qError || !data) {
          setShippingQuote(null);
          setQuoteError(qError || 'Shipping calculation unavailable.');
        } else {
          setShippingQuote(data);
          setQuoteError(null);
        }
      } catch {
        if (reqId !== quoteSeqRef.current) return;
        setShippingQuote(null);
        setQuoteError('Shipping calculation unavailable.');
      } finally {
        if (reqId === quoteSeqRef.current) {
          setQuoteLoading(false);
        }
      }
    }

    fetchQuote();
  }, [isHydrated, loading, error, cartItems.length, quotableItems]);

  if (!isHydrated) {
    return <div style={{ padding: '2rem', textAlign: 'center' }}>Loading cart...</div>;
  }

  if (cartItems.length === 0) {
    return (
      <div className="surface" style={{ padding: '3rem', textAlign: 'center' }}>
        {migrationMessages.length > 0 && (
          <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '1rem', borderRadius: '4px', marginBottom: '1.5rem', textAlign: 'left' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <ul style={{ margin: 0, paddingLeft: '1.25rem', fontSize: '0.875rem' }}>
                {migrationMessages.map((msg, i) => <li key={i}>{msg}</li>)}
              </ul>
              <button onClick={clearMigrationMessages} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 'bold' }}>×</button>
            </div>
          </div>
        )}
        <p style={{ color: 'var(--color-text-muted)', marginBottom: '1.5rem', fontSize: '1.125rem' }}>Your cart is currently empty.</p>
        <Link href="/products" className="btn btn-primary">Continue Shopping</Link>
      </div>
    );
  }

  if (loading) {
    return <div style={{ padding: '2rem', textAlign: 'center' }}>Loading cart items...</div>;
  }

  if (error) {
    return (
      <div className="surface" style={{ padding: '2rem', textAlign: 'center', backgroundColor: '#FEE2E2', color: '#B91C1C' }}>
        <p>{error}</p>
        <button onClick={() => window.location.reload()} className="btn btn-secondary" style={{ marginTop: '1rem' }}>Retry</button>
      </div>
    );
  }

  const subtotal = cartItems.reduce((total, item) => {
    const variant = variants[item.variantId];
    if (variant && variant.productActive && variant.variantActive && variant.stockQuantity >= variant.moq) {
      const quantity = Math.min(item.quantity, variant.stockQuantity);

      let effectiveUnitPrice = variant.price;
      if (variant.priceTiers && variant.priceTiers.length > 0) {
        const applicableTier = [...variant.priceTiers]
            .sort((a, b) => b.minQuantity - a.minQuantity)
            .find(t => t.minQuantity <= quantity);
        if (applicableTier) {
            effectiveUnitPrice = applicableTier.unitPrice;
        }
      }

      return total + effectiveUnitPrice * quantity;
    }
    return total;
  }, 0);

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '2rem' }}>
      {migrationMessages.length > 0 && (
        <div className="surface" style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '1rem', borderRadius: '4px', borderColor: '#F59E0B' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <p style={{ fontWeight: 600, marginBottom: '0.5rem' }}>Cart Update Notes:</p>
              <ul style={{ margin: 0, paddingLeft: '1.25rem', fontSize: '0.875rem' }}>
                {migrationMessages.map((msg, i) => <li key={i}>{msg}</li>)}
              </ul>
            </div>
            <button onClick={clearMigrationMessages} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 'bold', padding: '0.25rem' }}>×</button>
          </div>
        </div>
      )}

      <div className="surface" style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--color-border)', backgroundColor: 'var(--color-bg-cream)' }}>
              <th style={{ padding: '1rem' }}>Product</th>
              <th style={{ padding: '1rem' }}>Price</th>
              <th style={{ padding: '1rem' }}>Quantity</th>
              <th style={{ padding: '1rem' }}>Total</th>
              <th style={{ padding: '1rem' }}></th>
            </tr>
          </thead>
          <tbody>
            {cartItems.map((item) => {
              const variant = variants[item.variantId];

              if (!variant || !variant.productActive || !variant.variantActive) {
                return (
                  <tr key={item.variantId} style={{ borderBottom: '1px solid var(--color-border)' }}>
                    <td colSpan={4} style={{ padding: '1rem', color: '#B91C1C' }}>Product unavailable or removed.</td>
                    <td style={{ padding: '1rem', textAlign: 'right' }}>
                      <button onClick={() => removeFromCart(item.variantId)} style={{ background: 'none', border: 'none', color: '#B91C1C', cursor: 'pointer', textDecoration: 'underline' }}>Remove</button>
                    </td>
                  </tr>
                );
              }

              const isOutOfStock = variant.stockQuantity < variant.moq;

              let effectiveQuantity = item.quantity;
              if (effectiveQuantity < variant.moq) effectiveQuantity = variant.moq;
              if (effectiveQuantity > variant.stockQuantity) effectiveQuantity = variant.stockQuantity - ((variant.stockQuantity - variant.moq) % variant.quantityIncrement);
              else if ((effectiveQuantity - variant.moq) % variant.quantityIncrement !== 0) {
                  effectiveQuantity = variant.moq + Math.floor((effectiveQuantity - variant.moq) / variant.quantityIncrement) * variant.quantityIncrement;
              }
              const quantity = isOutOfStock ? 0 : effectiveQuantity;

              let effectiveUnitPrice = variant.price;
              if (variant.priceTiers && variant.priceTiers.length > 0) {
                const applicableTier = [...variant.priceTiers]
                    .sort((a, b) => b.minQuantity - a.minQuantity)
                    .find(t => t.minQuantity <= quantity);
                if (applicableTier) {
                    effectiveUnitPrice = applicableTier.unitPrice;
                }
              }

              const attributeStrings = Object.entries(variant.attributes).map(([k, v]) => `${k}: ${v}`);

              return (
                <tr key={item.variantId} style={{ borderBottom: '1px solid var(--color-border)' }}>
                  <td style={{ padding: '1rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                      <div style={{
                        width: '60px',
                        height: '60px',
                        backgroundColor: 'var(--color-bg-cream)',
                        borderRadius: '4px',
                        overflow: 'hidden',
                        flexShrink: 0
                      }}>
                        {variant.imageUrls && variant.imageUrls.length > 0 ? (
                           /* eslint-disable-next-line @next/next/no-img-element */
                          <img src={variant.imageUrls[0]} alt={variant.productName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        ) : (
                          <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: 0.5 }}>
                            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1">
                              <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                              <circle cx="8.5" cy="8.5" r="1.5"></circle>
                              <polyline points="21 15 16 10 5 21"></polyline>
                            </svg>
                          </div>
                        )}
                      </div>
                      <div>
                        <Link href={`/products/${variant.productSlug}`} style={{ color: 'var(--color-primary-dark)', fontWeight: 500, textDecoration: 'none' }}>
                          {variant.productName}
                        </Link>
                        {attributeStrings.length > 0 && (
                           <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                              {attributeStrings.join(', ')}
                           </div>
                        )}
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.1rem' }}>
                          SKU: {variant.sku}
                        </div>
                        {variant.hsnCode != null && variant.hsnCode !== '' && (
                          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.1rem' }}>
                            HSN: {variant.hsnCode}
                          </div>
                        )}
                        {variant.gstRate != null && (
                          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.1rem' }}>
                            GST Rate: {variant.gstRate}%
                          </div>
                        )}
                        {variant.unitOfSale !== 'piece' && (
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.1rem' }}>
                                {variant.piecesPerUnit} {variant.piecesPerUnit > 1 ? 'pcs' : 'pc'} / {variant.unitOfSale}
                            </div>
                        )}
                        {variant.weightG != null && (
                          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.1rem' }}>
                            Weight: {formatWeightGrams(variant.weightG)} / {variant.unitOfSale}
                          </div>
                        )}
                        {isOutOfStock && <div style={{ color: '#B91C1C', fontSize: '0.875rem', marginTop: '0.25rem' }}>Out of stock</div>}
                      </div>
                    </div>
                  </td>
                  <td style={{ padding: '1rem' }}>
                    {formatCurrency(effectiveUnitPrice)} <span style={{ fontSize: '0.875rem' }}>per {variant.unitOfSale}</span>
                    {variant.piecesPerUnit > 1 && (
                      <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                        {formatCurrency(effectiveUnitPrice / variant.piecesPerUnit)} / pc
                      </div>
                    )}
                    {effectiveUnitPrice < variant.price && (
                      <div style={{ fontSize: '0.75rem', color: 'green', marginTop: '0.1rem' }}>Bulk Rate Applied</div>
                    )}
                  </td>
                  <td style={{ padding: '1rem' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <button
                        onClick={() => updateQuantity(item.variantId, quantity - variant.quantityIncrement, variant.stockQuantity)}
                        disabled={quantity <= variant.moq || isOutOfStock}
                        style={{ width: '28px', height: '28px', border: '1px solid var(--color-border)', background: 'white', borderRadius: '4px', cursor: (quantity <= variant.moq || isOutOfStock) ? 'not-allowed' : 'pointer' }}
                      >-</button>
                      <span style={{ width: '32px', textAlign: 'center' }}>{quantity}</span>
                      <button
                        onClick={() => updateQuantity(item.variantId, quantity + variant.quantityIncrement, variant.stockQuantity)}
                        disabled={quantity + variant.quantityIncrement > variant.stockQuantity || isOutOfStock}
                        style={{ width: '28px', height: '28px', border: '1px solid var(--color-border)', background: 'white', borderRadius: '4px', cursor: (quantity + variant.quantityIncrement > variant.stockQuantity || isOutOfStock) ? 'not-allowed' : 'pointer' }}
                      >+</button>
                        <span style={{ fontSize: '0.875rem' }}>{formatUnitLabel(variant.unitOfSale, quantity)}</span>
                      </div>
                      {variant.piecesPerUnit > 1 && !isOutOfStock && (
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                          Total: {quantity * variant.piecesPerUnit} {quantity * variant.piecesPerUnit > 1 ? 'pcs' : 'pc'}
                        </div>
                      )}
                    </div>
                  </td>
                  <td style={{ padding: '1rem', fontWeight: 500 }}>
                    {formatCurrency(effectiveUnitPrice * quantity)}
                  </td>
                  <td style={{ padding: '1rem', textAlign: 'right' }}>
                    <button
                      onClick={() => removeFromCart(item.variantId)}
                      style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', cursor: 'pointer' }}
                      aria-label="Remove item"
                    >
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M3 6h18"></path>
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                        <line x1="10" y1="11" x2="10" y2="17"></line>
                        <line x1="14" y1="11" x2="14" y2="17"></line>
                      </svg>
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <div className="surface" style={{ padding: '2rem', width: '100%', maxWidth: '420px', marginLeft: 'auto' }}>
          <h2 style={{ fontSize: '1.25rem', marginBottom: '1.5rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.75rem' }}>Order Summary</h2>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.75rem', fontSize: '1rem' }}>
            <span>Subtotal</span>
            <span style={{ fontWeight: 600 }}>{formatCurrency(shippingQuote?.subtotalAmount ?? subtotal)}</span>
          </div>

          {shippingQuote?.weightComplete && shippingQuote.totalWeightG != null && shippingQuote.totalWeightG > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.75rem', fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
              <span>Combined Weight</span>
              <span>{formatWeightGrams(shippingQuote.totalWeightG)}</span>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.75rem', fontSize: '1rem', color: 'var(--color-text-muted)' }}>
            <span>
              Estimated Shipping
              {shippingQuote?.shippingMode === 'weight_based' && shippingQuote.slabCount != null && (
                <span style={{ display: 'block', fontSize: '0.75rem' }}>
                  Weight-based ({shippingQuote.slabCount} {shippingQuote.slabCount === 1 ? 'slab' : 'slabs'})
                </span>
              )}
            </span>
            <span>
              {quoteLoading
                ? 'Calculating...'
                : shippingQuote?.quoteAvailable && shippingQuote.shippingCharge != null
                  ? formatCurrency(shippingQuote.shippingCharge)
                  : 'Unavailable'}
            </span>
          </div>

          {!quoteLoading && (quoteError || (shippingQuote && !shippingQuote.quoteAvailable && !shippingQuote.isEmpty)) && (
            <div style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '0.75rem', borderRadius: '4px', marginBottom: '1rem', fontSize: '0.8125rem' }}>
              <div>{quoteError || shippingQuote?.errorMessage || 'Shipping calculation is currently unavailable.'}</div>
              {shippingQuote?.missingWeightItems && shippingQuote.missingWeightItems.length > 0 && (
                <div style={{ marginTop: '0.35rem' }}>
                  Missing weight: {shippingQuote.missingWeightItems.map((m) => m.sku ? `${m.productName} (${m.sku})` : m.productName).join(', ')}
                </div>
              )}
            </div>
          )}

          {shippingQuote?.quoteAvailable && shippingQuote.totalAmount != null && (
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '1.25rem', fontSize: '1.125rem', fontWeight: 600, borderTop: '1px solid var(--color-border)', paddingTop: '0.75rem' }}>
              <span>Estimated Total</span>
              <span>{formatCurrency(shippingQuote.totalAmount)}</span>
            </div>
          )}

          <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)', marginBottom: '1.5rem' }}>
            Shipping charges shown at checkout. Final rates are confirmed before payment.
          </p>
          <Link href="/checkout" className="btn btn-primary" style={{ display: 'block', textAlign: 'center', width: '100%', padding: '0.75rem', fontSize: '1rem', textDecoration: 'none' }}>
            Proceed to Checkout
          </Link>
        </div>
      </div>
    </div>
  );
}
