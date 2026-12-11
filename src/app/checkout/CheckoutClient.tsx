'use client';

import React, { useState, useEffect, useRef, useTransition } from 'react';
import Link from 'next/link';
import Script from 'next/script';
import { useCart } from '@/context/CartContext';
import { getCartVariants, getShippingQuoteAction, CartVariantDetails, type ShippingQuote } from '@/app/cart/actions';
import { placeOrderAction, verifyPaymentAction } from './actions';
import { formatCurrency, formatUnitLabel } from '@/lib/format';
import { formatWeightGrams, toConfirmedQuotePayload, type ReplayedOrderSummary } from '@/lib/shipping';

interface RazorpayResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayErrorResponse {
  error: {
    description: string;
  };
}

interface RazorpayInstance {
  on(event: string, handler: (response: RazorpayErrorResponse) => void): void;
  open(): void;
}

declare global {
  interface Window {
    Razorpay: new (options: Record<string, unknown>) => RazorpayInstance;
  }
}

export default function CheckoutClient({ checkoutEnabled = true }: { checkoutEnabled?: boolean }) {
  const { cartItems, isHydrated, removeFromCart, updateQuantity } = useCart();
  const [variants, setVariants] = useState<Record<string, CartVariantDetails>>({});
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [shippingQuote, setShippingQuote] = useState<ShippingQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteRefreshNonce, setQuoteRefreshNonce] = useState(0);
  const quoteSeqRef = useRef(0);
  const hasLoadedRef = useRef(false);

  const [isPending, startTransition] = useTransition();
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [cartErrors, setCartErrors] = useState<string[]>([]);
  const [generalError, setGeneralError] = useState('');
  const [orderId, setOrderId] = useState<string | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<'pending' | 'success' | 'failed' | 'reconciliation_required' | null>(null);
  const [replayedOrderReview, setReplayedOrderReview] = useState<ReplayedOrderSummary | null>(null);
  const [replayConfirmed, setReplayConfirmed] = useState(false);

  const [checkoutAttemptId, setCheckoutAttemptId] = useState<string>('');

  useEffect(() => {
    let id = sessionStorage.getItem('checkoutAttemptId');
    if (!id) {
        id = crypto.randomUUID();
        sessionStorage.setItem('checkoutAttemptId', id);
    }
    // We update state asynchronously to satisfy React concurrent standards
    setTimeout(() => {
       setCheckoutAttemptId(id as string);
    }, 0);
  }, []);

  const refreshCheckoutAttempt = () => {
      const newId = crypto.randomUUID();
      sessionStorage.setItem('checkoutAttemptId', newId);
      setCheckoutAttemptId(newId);
      setReplayedOrderReview(null);
      setReplayConfirmed(false);
  };

  useEffect(() => {
    if (!isHydrated) return;

    const reqId = ++quoteSeqRef.current;

    async function loadCheckoutData() {
      await Promise.resolve();
      if (reqId !== quoteSeqRef.current) return;

      setReplayedOrderReview(null);
      setReplayConfirmed(false);

      if (cartItems.length === 0) {
        setShippingQuote(null);
        setQuoteError(null);
        setQuoteLoading(false);
        setLoading(false);
        hasLoadedRef.current = true;
        return;
      }

      if (!hasLoadedRef.current) {
        setLoading(true);
      }
      setQuoteLoading(true);
      setQuoteError(null);
      const ids = cartItems.map(item => item.variantId);

      try {
        const [{ data, error }, quoteRes] = await Promise.all([
          getCartVariants(ids),
          getShippingQuoteAction(cartItems),
        ]);
        if (reqId !== quoteSeqRef.current) return;

        if (error) {
          setFetchError(error);
        } else {
          const variantMap: Record<string, CartVariantDetails> = {};
          data.forEach(v => {
            variantMap[v.variantId] = v;
          });
          setVariants(variantMap);
        }

        if (quoteRes.error || !quoteRes.data) {
          setShippingQuote(null);
          setQuoteError(quoteRes.error || 'Shipping calculation is currently unavailable.');
        } else {
          setShippingQuote(quoteRes.data);
          setQuoteError(null);
        }
      } catch (err: unknown) {
        if (reqId !== quoteSeqRef.current) return;
        console.error(err);
        setFetchError('Failed to load cart products.');
      } finally {
        if (reqId === quoteSeqRef.current) {
          hasLoadedRef.current = true;
          setLoading(false);
          setQuoteLoading(false);
        }
      }
    }

    loadCheckoutData();
  }, [cartItems, isHydrated, quoteRefreshNonce]);

  if (!isHydrated) {
    return <div style={{ padding: '2rem', textAlign: 'center' }}>Loading...</div>;
  }

  if (cartItems.length === 0 && !orderId) {
    return (
      <div className="surface" style={{ padding: '3rem', textAlign: 'center' }}>
        <p style={{ color: 'var(--color-text-muted)', marginBottom: '1.5rem', fontSize: '1.125rem' }}>Your cart is empty. Cannot proceed to checkout.</p>
        <Link href="/cart" className="btn btn-secondary">Return to Cart</Link>
      </div>
    );
  }

  if (loading) {
    return <div style={{ padding: '2rem', textAlign: 'center' }}>Loading checkout...</div>;
  }

  if (fetchError) {
    return (
      <div className="surface" style={{ padding: '2rem', textAlign: 'center', backgroundColor: '#FEE2E2', color: '#B91C1C' }}>
        <p>{fetchError}</p>
        <Link href="/cart" className="btn btn-secondary" style={{ marginTop: '1rem' }}>Return to Cart</Link>
      </div>
    );
  }

  if (orderId && paymentStatus === 'success') {
    return (
      <div className="surface" style={{ padding: '3rem', textAlign: 'center', backgroundColor: '#D1FAE5', color: '#065F46' }}>
        <h2 style={{ marginBottom: '1rem' }}>Payment Successful!</h2>
        <p style={{ marginBottom: '1rem' }}>Thank you for your purchase. Your order has been placed and payment confirmed.</p>
        <p style={{ marginBottom: '2rem', fontWeight: 600, fontSize: '1.125rem' }}>Order ID: {orderId}</p>
        <Link href="/" className="btn btn-primary">Return to Home</Link>
      </div>
    );
  }

  if (orderId && paymentStatus === 'reconciliation_required') {
    return (
      <div className="surface" style={{ padding: '3rem', textAlign: 'center', backgroundColor: '#FEF3C7', color: '#92400E' }}>
        <h2 style={{ marginBottom: '1rem' }}>Payment Received</h2>
        <p style={{ marginBottom: '1rem' }}>Your payment was successful, but the items in your cart were no longer available for fulfillment. Our team will review this and contact you to resolve the matter or issue a refund.</p>
        <p style={{ marginBottom: '2rem', fontWeight: 600, fontSize: '1.125rem' }}>Order ID: {orderId}</p>
        <Link href="/" className="btn btn-primary">Return to Home</Link>
      </div>
    );
  }

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormErrors({});
    setCartErrors([]);
    setGeneralError('');

    const formData = new FormData(e.currentTarget);

    startTransition(async () => {
      const result = await placeOrderAction(formData, cartItems);

      if (result.fieldErrors) {
        setFormErrors(result.fieldErrors);
        return;
      }
      if (result.cartErrors) {
        setCartErrors(result.cartErrors);
        return;
      }
      if (result.error) {
        setGeneralError(result.error);
        if (
          'replayConfirmationRequired' in result &&
          result.replayConfirmationRequired &&
          'replayedOrder' in result &&
          result.replayedOrder
        ) {
          setReplayedOrderReview(result.replayedOrder);
          setReplayConfirmed(false);
          return;
        }
        if ('clearAttempt' in result && result.clearAttempt) {
            refreshCheckoutAttempt();
        }
        if ('quoteChanged' in result && result.quoteChanged) {
            setQuoteRefreshNonce((n) => n + 1);
        }
        return;
      }

      if (result.success && result.rzpOrderId) {
          const options = {
              key: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID,
              amount: result.amountPaise,
              currency: 'INR',
              name: 'Alex Imitation',
              description: 'Checkout Payment',
              order_id: result.rzpOrderId,
              handler: async function (response: RazorpayResponse) {
                  setPaymentStatus('pending');
                  const verifyResult = await verifyPaymentAction(
                      result.orderId as string,
                      response.razorpay_payment_id,
                      response.razorpay_order_id,
                      response.razorpay_signature
                  );
                  if (verifyResult.error) {
                      setGeneralError(verifyResult.error);
                      setPaymentStatus('failed');
                  } else {
                      setOrderId(result.orderId as string);
                      if (verifyResult.fulfilled) {
                          if (!verifyResult.replayed && verifyResult.purchasedItems) {
                              verifyResult.purchasedItems.forEach((pItem: { variant_id: string; quantity: number }) => {
                                  const cartItem = cartItems.find(c => c.variantId === pItem.variant_id);
                                  if (cartItem) {
                                      const remaining = cartItem.quantity - pItem.quantity;
                                      if (remaining <= 0) {
                                          removeFromCart(pItem.variant_id);
                                      } else {
                                          updateQuantity(pItem.variant_id, remaining, 999999);
                                      }
                                  }
                              });
                          }
                          setPaymentStatus('success');
                      } else {
                          setPaymentStatus(verifyResult.reconciliationRequired ? 'reconciliation_required' : 'failed');
                      }
                  }
              },
              prefill: {
                  name: result.customerDetails?.name,
                  email: result.customerDetails?.email,
                  contact: result.customerDetails?.phone
              },
              theme: {
                  color: '#3B82F6'
              },
              modal: {
                  ondismiss: function() {
                      setGeneralError('Payment was cancelled. You can try placing the order again.');
                  }
              }
          };

          if (typeof window.Razorpay === 'undefined') {
              setGeneralError('Payment gateway is currently loading or unavailable. Please try again in a moment.');
              return;
          }

          const rzp = new window.Razorpay(options as Record<string, unknown>);
          rzp.on('payment.failed', function (response: RazorpayErrorResponse){
              console.error(response.error);
              setGeneralError('Payment failed. Please try again.');
          });
          rzp.open();
      }
    });
  };

  const confirmedQuotePayload = toConfirmedQuotePayload(shippingQuote);
  const confirmedQuoteJson = confirmedQuotePayload ? JSON.stringify(confirmedQuotePayload) : '';

  return (
    <>
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 350px', gap: '2rem', alignItems: 'start' }}>

        <div className="surface" style={{ padding: '2rem' }}>
          <h2 style={{ fontSize: '1.25rem', marginBottom: '1.5rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.75rem' }}>Shipping Information</h2>

          <form id="checkout-form" onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            {generalError && (
              <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '1rem', borderRadius: '4px', fontWeight: 500 }}>
                {generalError}
              </div>
            )}

            <input type="hidden" name="checkoutAttemptId" value={checkoutAttemptId} />
            <input type="hidden" name="confirmedQuote" value={confirmedQuoteJson} />
            <input
              type="hidden"
              name="acknowledgedReplayOrder"
              value={
                replayConfirmed && replayedOrderReview
                  ? JSON.stringify({
                      order_id: replayedOrderReview.orderId,
                      subtotal_amount: replayedOrderReview.subtotalAmount,
                      shipping_charge: replayedOrderReview.shippingCharge,
                      total_amount: replayedOrderReview.totalAmount,
                    })
                  : ''
              }
            />

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>Full Name *</label>
                <input type="text" name="name" style={{ padding: '0.75rem', border: formErrors.name ? '1px solid #B91C1C' : '1px solid var(--color-border)', borderRadius: '4px' }} required />
                {formErrors.name && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{formErrors.name}</span>}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>Phone Number *</label>
                <input type="tel" name="phone" style={{ padding: '0.75rem', border: formErrors.phone ? '1px solid #B91C1C' : '1px solid var(--color-border)', borderRadius: '4px' }} required />
                {formErrors.phone && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{formErrors.phone}</span>}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <label style={{ fontWeight: 500 }}>Email Address *</label>
              <input type="email" name="email" style={{ padding: '0.75rem', border: formErrors.email ? '1px solid #B91C1C' : '1px solid var(--color-border)', borderRadius: '4px' }} required />
              {formErrors.email && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{formErrors.email}</span>}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <label style={{ fontWeight: 500 }}>Address Line 1 *</label>
              <input type="text" name="line1" style={{ padding: '0.75rem', border: formErrors.line1 ? '1px solid #B91C1C' : '1px solid var(--color-border)', borderRadius: '4px' }} required />
              {formErrors.line1 && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{formErrors.line1}</span>}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <label style={{ fontWeight: 500 }}>Address Line 2 (Optional)</label>
              <input type="text" name="line2" style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>City *</label>
                <input type="text" name="city" style={{ padding: '0.75rem', border: formErrors.city ? '1px solid #B91C1C' : '1px solid var(--color-border)', borderRadius: '4px' }} required />
                {formErrors.city && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{formErrors.city}</span>}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>State / Province</label>
                <input type="text" name="state" style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>Postal Code *</label>
                <input type="text" name="postalCode" style={{ padding: '0.75rem', border: formErrors.postalCode ? '1px solid #B91C1C' : '1px solid var(--color-border)', borderRadius: '4px' }} required />
                {formErrors.postalCode && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{formErrors.postalCode}</span>}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>Country *</label>
                <input type="text" name="country" style={{ padding: '0.75rem', border: formErrors.country ? '1px solid #B91C1C' : '1px solid var(--color-border)', borderRadius: '4px' }} required />
                {formErrors.country && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{formErrors.country}</span>}
              </div>
            </div>
          </form>
        </div>

        <div className="surface" style={{ padding: '2rem', position: 'sticky', top: '2rem' }}>
          <h2 style={{ fontSize: '1.25rem', marginBottom: '1.5rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.75rem' }}>Order Summary</h2>

          {cartErrors.length > 0 && (
            <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '1rem', borderRadius: '4px', marginBottom: '1.5rem' }}>
              <ul style={{ margin: 0, paddingLeft: '1.25rem', fontSize: '0.875rem' }}>
                {cartErrors.map((err, i) => <li key={i}>{err}</li>)}
              </ul>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginBottom: '1.5rem' }}>
            {cartItems.map((item) => {
              const variant = variants[item.variantId];
              if (!variant || !variant.productActive || !variant.variantActive) return null;

              
              let effectiveUnitPrice = variant.price;
              if (variant.priceTiers && variant.priceTiers.length > 0) {
                const applicableTier = [...variant.priceTiers]
                    .sort((a, b) => b.minQuantity - a.minQuantity)
                    .find(t => t.minQuantity <= item.quantity);
                if (applicableTier) {
                    effectiveUnitPrice = applicableTier.unitPrice;
                }
              }
              const lineTotal = effectiveUnitPrice * item.quantity;
              const attributeStrings = Object.entries(variant.attributes).map(([k, v]) => `${k}: ${v}`);

              return (
                <div key={item.variantId} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.875rem' }}>
                  <div>
                    <span style={{ fontWeight: 500 }}>{variant.productName}</span>
                    {attributeStrings.length > 0 && (
                       <div style={{ color: 'var(--color-text-muted)' }}>{attributeStrings.join(', ')}</div>
                    )}
                    <div style={{ color: 'var(--color-text-muted)' }}>
                      Qty: {item.quantity} {formatUnitLabel(variant.unitOfSale, item.quantity)}
                      {variant.piecesPerUnit > 1 && (
                        <span style={{ marginLeft: '0.5rem', fontSize: '0.75rem' }}>
                          ({item.quantity * variant.piecesPerUnit} {item.quantity * variant.piecesPerUnit > 1 ? 'pcs' : 'pc'})
                        </span>
                      )}
                    </div>
                    {variant.hsnCode != null && variant.hsnCode !== '' && (
                      <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                        HSN: {variant.hsnCode}
                      </div>
                    )}
                    {variant.gstRate != null && (
                      <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                        GST Rate: {variant.gstRate}%
                      </div>
                    )}
                  </div>
                  <div style={{ fontWeight: 500 }}>{formatCurrency(lineTotal)}</div>
                </div>
              );
            })}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem', fontSize: '1rem', color: 'var(--color-text-muted)', borderTop: '1px solid var(--color-border)', paddingTop: '1rem' }}>
            <span>Subtotal</span>
            <span>{shippingQuote?.subtotalAmount != null ? formatCurrency(shippingQuote.subtotalAmount) : 'Unavailable'}</span>
          </div>

          {shippingQuote?.weightComplete && shippingQuote.totalWeightG != null && shippingQuote.totalWeightG > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem', fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
              <span>Combined Weight</span>
              <span>{formatWeightGrams(shippingQuote.totalWeightG)}</span>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.75rem', fontSize: '1rem', color: 'var(--color-text-muted)' }}>
            <span>
              Shipping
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

          {!quoteLoading && (quoteError || (shippingQuote && !shippingQuote.quoteAvailable)) && (
            <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '0.75rem', borderRadius: '4px', marginBottom: '1rem', fontSize: '0.8125rem' }}>
              <div>{quoteError || shippingQuote?.errorMessage || 'Shipping calculation is unavailable for this order.'}</div>
              {shippingQuote?.missingWeightItems && shippingQuote.missingWeightItems.length > 0 && (
                <div style={{ marginTop: '0.35rem' }}>
                  Affected items: {shippingQuote.missingWeightItems.map((m) => m.sku ? `${m.productName} (${m.sku})` : m.productName).join(', ')}
                </div>
              )}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '1.5rem', fontSize: '1.125rem', fontWeight: 600, borderTop: '1px solid var(--color-border)', paddingTop: '0.5rem' }}>
            <span>Total</span>
            <span>
              {quoteLoading
                ? 'Calculating...'
                : shippingQuote?.quoteAvailable && shippingQuote.totalAmount != null
                  ? formatCurrency(shippingQuote.totalAmount)
                  : 'Unavailable'}
            </span>
          </div>

          {replayedOrderReview && (
            <div style={{ backgroundColor: '#FEF3C7', border: '1px solid #F59E0B', color: '#92400E', padding: '0.875rem', borderRadius: '4px', marginBottom: '1rem', fontSize: '0.8125rem' }}>
              <div style={{ fontWeight: 600, marginBottom: '0.4rem' }}>
                Existing Pending Order Review Required
              </div>
              <p style={{ margin: '0 0 0.5rem 0' }}>
                Your current checkout session already has a pending order (<code>{replayedOrderReview.orderId.slice(0, 8)}...</code>) with the stored amounts below. Confirming will resume payment for that existing order without creating a duplicate order.
              </p>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.2rem' }}>
                <span>Stored Subtotal</span>
                <strong>{formatCurrency(replayedOrderReview.subtotalAmount)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.2rem' }}>
                <span>Stored Shipping</span>
                <strong>{formatCurrency(replayedOrderReview.shippingCharge)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.6rem', borderTop: '1px solid #F59E0B', paddingTop: '0.25rem' }}>
                <span>Existing Order Total</span>
                <strong>{formatCurrency(replayedOrderReview.totalAmount)}</strong>
              </div>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', cursor: 'pointer', fontWeight: 500 }}>
                <input
                  type="checkbox"
                  checked={replayConfirmed}
                  onChange={(e) => setReplayConfirmed(e.target.checked)}
                  style={{ marginTop: '0.15rem' }}
                />
                <span>
                  I have reviewed the existing order total ({formatCurrency(replayedOrderReview.totalAmount)}) and want to proceed with payment.
                </span>
              </label>
            </div>
          )}

          <button
            form="checkout-form"
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%', padding: '0.75rem', fontSize: '1rem' }}
            disabled={
              !checkoutEnabled ||
              isPending ||
              paymentStatus === 'pending' ||
              quoteLoading ||
              !confirmedQuotePayload ||
              !shippingQuote?.quoteAvailable ||
              (replayedOrderReview !== null && !replayConfirmed)
            }
          >
            {!checkoutEnabled
              ? 'Checkout Disabled'
              : quoteLoading
                ? 'Calculating Shipping...'
                : !shippingQuote?.quoteAvailable || !confirmedQuotePayload
                  ? 'Shipping Unavailable'
                  : replayedOrderReview !== null && !replayConfirmed
                    ? 'Confirm Existing Order Amount to Pay'
                    : isPending
                      ? 'Preparing Payment...'
                      : paymentStatus === 'pending'
                        ? 'Verifying...'
                        : replayedOrderReview !== null && replayConfirmed
                          ? `Pay Existing Order (${formatCurrency(replayedOrderReview.totalAmount)})`
                          : 'Pay with Razorpay'}
          </button>
        </div>

      </div>
    </>
  );
}
