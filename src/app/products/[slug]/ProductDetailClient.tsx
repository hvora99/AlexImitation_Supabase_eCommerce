'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Product } from '@/types/product';
import { CATEGORIES } from '@/config/categories';
import { useCart } from '@/context/CartContext';
import { formatCurrency, formatUnitLabel } from '@/lib/format';

interface ProductDetailClientProps {
  product: Product;
}

export default function ProductDetailClient({ product }: ProductDetailClientProps) {
  const { addToCart, cartItems, isHydrated } = useCart();
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [rawQuantity, setRawQuantity] = useState<number | null>(null);
  const [cartMessage, setCartMessage] = useState('');

  const category = CATEGORIES.find(c => c.id === product.categoryId);

  // Variant logic
  const activeVariants = product.variants?.filter(v => v.isActive) || [];
  const isVariable = product.productType === 'variable';

  const attributeOptions: Record<string, string[]> = {};
  if (isVariable) {
    activeVariants.forEach(variant => {
      Object.entries(variant.attributes).forEach(([key, value]) => {
        if (!attributeOptions[key]) {
          attributeOptions[key] = [];
        }
        if (!attributeOptions[key].includes(value)) {
          attributeOptions[key].push(value);
        }
      });
    });
  }

  const [selectedAttributes, setSelectedAttributes] = useState<Record<string, string>>(() => {
    if (isVariable && activeVariants.length > 0) {
      const defaultVariant = activeVariants.find(v => v.isDefault) || activeVariants[0];
      return { ...defaultVariant.attributes };
    }
    return {};
  });

  const handleAttributeSelect = (key: string, value: string) => {
    setSelectedAttributes(prev => ({ ...prev, [key]: value }));
    setRawQuantity(null); // Reset quantity when variant changes
  };

  const selectedVariant = isVariable ? activeVariants.find(variant => {
    return Object.keys(attributeOptions).every(key => variant.attributes[key] === selectedAttributes[key]);
  }) : (activeVariants.find(v => v.isDefault) || activeVariants[0]);

  const currentMoq = selectedVariant?.moq || 1;
  const currentIncrement = selectedVariant?.quantity_increment || 1;
  const currentUnit = selectedVariant?.unit_of_sale || 'piece';
  const currentPpu = selectedVariant?.pieces_per_unit || 1;
  const currentTiers = selectedVariant?.price_tiers || [];

  const currentPrice = selectedVariant ? selectedVariant.price : null;
  const currentComparePrice = selectedVariant ? selectedVariant.compareAtPrice : null;
  const currentMrp = selectedVariant ? selectedVariant.mrp : null;
  const currentHsn = selectedVariant ? selectedVariant.hsn_code : null;
  const currentGst = selectedVariant ? selectedVariant.gst_rate : null;
  const currentStock = selectedVariant ? selectedVariant.stockQuantity : 0;
  const currentSku = selectedVariant ? selectedVariant.sku : null;

  const currentQuantityInCart = cartItems.find(item => item.variantId === selectedVariant?.id)?.quantity || 0;
  const maxSelectable = currentStock > 0 ? Math.max(0, currentStock - currentQuantityInCart) : 0;

  // Enforce increment and boundaries
  let effectiveQuantity = rawQuantity !== null ? rawQuantity : currentMoq;
  if (effectiveQuantity < currentMoq) effectiveQuantity = currentMoq;
  if (effectiveQuantity > maxSelectable) effectiveQuantity = maxSelectable - ((maxSelectable - currentMoq) % currentIncrement);
  else if ((effectiveQuantity - currentMoq) % currentIncrement !== 0) {
      effectiveQuantity = currentMoq + Math.floor((effectiveQuantity - currentMoq) / currentIncrement) * currentIncrement;
  }
  const quantity = effectiveQuantity;

  let effectiveUnitPrice = currentPrice;
  if (currentPrice !== null) {
      const applicableTier = [...currentTiers].sort((a, b) => b.minQuantity - a.minQuantity).find(t => t.minQuantity <= quantity + currentQuantityInCart);
      if (applicableTier) effectiveUnitPrice = applicableTier.unitPrice;
  }

  const isAddToCartDisabled =
    !isHydrated ||
    !selectedVariant ||
    !selectedVariant.isActive ||
    currentStock < currentMoq ||
    maxSelectable < currentMoq;

  const handleQuantityChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseInt(e.target.value, 10);
    if (isNaN(val)) return;
    setRawQuantity(val);
  };

  const handleAddToCart = () => {
    if (isAddToCartDisabled) {
      if (maxSelectable < 1 && currentStock > 0) {
        setCartMessage('You have reached the maximum available quantity for this item.');
      } else {
        setCartMessage('Sorry, this product is currently out of stock.');
      }
      return;
    }

    addToCart(product.id, selectedVariant.id, quantity, selectedVariant.stockQuantity);
    setCartMessage(`Added ${quantity} of ${product.name} to cart.`);
    setTimeout(() => setCartMessage(''), 3000);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
      <nav style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', overflowX: 'auto', whiteSpace: 'nowrap', paddingBottom: '0.5rem' }}>
        <Link href="/" style={{ color: 'inherit', textDecoration: 'none' }}>Home</Link>
        <span style={{ margin: '0 0.5rem' }}>/</span>
        <Link href="/products" style={{ color: 'inherit', textDecoration: 'none' }}>Products</Link>
        {category && (
          <>
            <span style={{ margin: '0 0.5rem' }}>/</span>
            <Link href={`/categories/${category.slug}`} style={{ color: 'inherit', textDecoration: 'none' }}>{category.title}</Link>
          </>
        )}
        <span style={{ margin: '0 0.5rem' }}>/</span>
        <span style={{ color: 'var(--color-text)' }}>{product.name}</span>
      </nav>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: '3rem' }}>
        {/* Image Gallery */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {(() => {
            const imagesList = product.imageUrls || [];
            const safeSelectedIndex =
              imagesList.length > 0 && selectedImageIndex >= 0 && selectedImageIndex < imagesList.length
                ? selectedImageIndex
                : 0;

            return (
              <>
                <div style={{
                  width: '100%',
                  aspectRatio: '1/1',
                  backgroundColor: 'var(--color-bg-cream)',
                  border: '1px solid var(--color-border)',
                  borderRadius: '8px',
                  overflow: 'hidden',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}>
                  {imagesList.length > 0 ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={imagesList[safeSelectedIndex]}
                      alt={`${product.name} - Image ${safeSelectedIndex + 1}`}
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  ) : (
                    <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.5" aria-label={`${product.name} image unavailable`}>
                      <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                      <circle cx="8.5" cy="8.5" r="1.5"></circle>
                      <polyline points="21 15 16 10 5 21"></polyline>
                    </svg>
                  )}
                </div>

                {imagesList.length > 1 && (
                  <div style={{ display: 'flex', gap: '0.5rem', overflowX: 'auto', paddingBottom: '0.5rem' }}>
                    {imagesList.map((url, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setSelectedImageIndex(idx)}
                        aria-label={`View ${product.name} image ${idx + 1}`}
                        aria-pressed={safeSelectedIndex === idx}
                        style={{
                          width: '80px',
                          height: '80px',
                          flexShrink: 0,
                          border: safeSelectedIndex === idx ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
                          borderRadius: '4px',
                          overflow: 'hidden',
                          padding: 0,
                          cursor: 'pointer'
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={url}
                          alt={`${product.name} thumbnail ${idx + 1}`}
                          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                        />
                      </button>
                    ))}
                  </div>
                )}
              </>
            );
          })()}
        </div>

        {/* Product Info */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          <div>
            <h1 style={{ fontSize: '2rem', marginBottom: '0.5rem', color: 'var(--color-primary-dark)' }}>{product.name}</h1>
            <div style={{ fontSize: '1.5rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '1rem' }}>
              {effectiveUnitPrice !== null ? <>{formatCurrency(effectiveUnitPrice)} <span style={{ fontSize: '1rem', fontWeight: 400 }}>per {currentUnit}</span></> : 'Unavailable'}
              {effectiveUnitPrice !== null && currentPpu > 1 && (
                <span style={{ fontSize: '0.875rem', fontWeight: 400, color: 'var(--color-text-muted)' }}>
                  ({formatCurrency(effectiveUnitPrice / currentPpu)} / pc)
                </span>
              )}
              {(currentComparePrice != null && (effectiveUnitPrice === null || effectiveUnitPrice <= currentComparePrice)) && (
                <span style={{ fontSize: '1rem', textDecoration: 'line-through', color: 'var(--color-text-muted)', fontWeight: 400 }}>
                  {formatCurrency(currentComparePrice)}
                </span>
              )}
              {effectiveUnitPrice !== null && currentPrice !== null && effectiveUnitPrice < currentPrice && (
                 <span style={{ fontSize: '0.875rem', color: 'green', fontWeight: 600 }}>Bulk Savings!</span>
              )}
            </div>
            {currentUnit !== 'piece' && (
              <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                Sold per {currentUnit} ({currentPpu} {formatUnitLabel('piece', currentPpu)})
              </div>
            )}
              {(currentMrp != null || (currentHsn != null && currentHsn !== '') || currentGst != null) && (
                <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', marginTop: '0.5rem', display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                  {currentMrp != null && <span>MRP: {formatCurrency(currentMrp)}</span>}
                  {currentHsn != null && currentHsn !== '' && <span>HSN Code: {currentHsn}</span>}
                  {currentGst != null && <span>GST Rate: {currentGst}%</span>}
                </div>
              )}
            <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
              Minimum Order Quantity: {currentMoq} {formatUnitLabel(currentUnit, currentMoq)} (Increments of {currentIncrement})
            </div>
          </div>

          <div style={{ padding: '1.5rem', backgroundColor: 'var(--color-bg-cream)', borderRadius: '8px', border: '1px solid var(--color-border)' }}>


            {/* Dynamic Variants Selectors */}
            {isVariable && Object.keys(attributeOptions).length > 0 && (
              <div style={{ marginBottom: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '1.5rem' }}>
                {Object.entries(attributeOptions).map(([key, values]) => (
                  <div key={key}>
                    <span style={{ fontWeight: 500, display: 'block', marginBottom: '0.5rem' }}>{key}</span>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      {values.map(val => (
                        <button
                          key={val}
                          onClick={() => handleAttributeSelect(key, val)}
                          style={{
                            padding: '0.5rem 1rem',
                            border: selectedAttributes[key] === val ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
                            borderRadius: '4px',
                            backgroundColor: selectedAttributes[key] === val ? 'var(--color-surface)' : 'transparent',
                            color: selectedAttributes[key] === val ? 'var(--color-primary-dark)' : 'inherit',
                            fontWeight: selectedAttributes[key] === val ? 600 : 400,
                            cursor: 'pointer'
                          }}
                        >
                          {val}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ marginBottom: '1rem' }}>
              <span style={{ fontWeight: 500 }}>Availability: </span>
              {!selectedVariant ? (
                <span style={{ color: '#DC2626', fontWeight: 600 }}>Unavailable</span>
              ) : currentStock > 0 ? (
                <span style={{ color: '#059669', fontWeight: 600 }}>In Stock ({currentStock} available)</span>
              ) : (
                <span style={{ color: '#DC2626', fontWeight: 600 }}>Out of Stock</span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'flex-end', gap: '1rem', marginBottom: '1rem' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                <label htmlFor="quantity" style={{ fontSize: '0.875rem', fontWeight: 500 }}>Quantity ({formatUnitLabel(currentUnit, 2)})</label>
                <input
                  type="number"
                  id="quantity"
                  min={currentMoq}
                  max={maxSelectable || currentMoq}
                  step={currentIncrement}
                  value={quantity}
                  onChange={handleQuantityChange}
                  disabled={isAddToCartDisabled}
                  style={{
                    width: '80px',
                    padding: '0.5rem',
                    border: '1px solid var(--color-border)',
                    borderRadius: '4px',
                    textAlign: 'center'
                  }}
                />
              </div>
              <button
                className="btn btn-primary"
                onClick={handleAddToCart}
                disabled={isAddToCartDisabled}
                style={{ flex: 1, padding: '0.75rem', fontSize: '1rem' }}
              >
                {!isHydrated ? 'Loading...' : !selectedVariant ? 'Unavailable' : currentStock < currentMoq ? 'Out of Stock' : maxSelectable < currentMoq ? 'Max in Cart' : 'Add to Cart'}
              </button>
            </div>

            {currentTiers.length > 0 && (
                <div style={{ marginTop: '1.5rem', paddingTop: '1.5rem', borderTop: '1px solid var(--color-border)' }}>
                    <h4 style={{ margin: '0 0 1rem 0' }}>Bulk Pricing (per {currentUnit})</h4>
                    <table style={{ width: '100%', fontSize: '0.875rem', borderCollapse: 'collapse', textAlign: 'left' }}>
                        <thead>
                            <tr>
                                <th style={{ padding: '0.5rem', borderBottom: '1px solid var(--color-border)' }}>Quantity</th>
                                <th style={{ padding: '0.5rem', borderBottom: '1px solid var(--color-border)' }}>Unit Price</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr>
                                <td style={{ padding: '0.5rem', borderBottom: '1px solid var(--color-border)' }}>{currentMoq}+</td>
                                <td style={{ padding: '0.5rem', borderBottom: '1px solid var(--color-border)' }}>{formatCurrency(currentPrice || 0)}</td>
                            </tr>
                            {[...currentTiers].sort((a, b) => a.minQuantity - b.minQuantity).map((tier, i) => (
                                <tr key={i}>
                                    <td style={{ padding: '0.5rem', borderBottom: '1px solid var(--color-border)' }}>{tier.minQuantity}+</td>
                                    <td style={{ padding: '0.5rem', borderBottom: '1px solid var(--color-border)' }}>{formatCurrency(tier.unitPrice)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}


            {cartMessage && (
              <div style={{
                padding: '0.75rem',
                backgroundColor: cartMessage.includes('Sorry') ? '#FEE2E2' : '#D1FAE5',
                color: cartMessage.includes('Sorry') ? '#B91C1C' : '#065F46',
                borderRadius: '4px',
                fontSize: '0.875rem',
                fontWeight: 500,
                textAlign: 'center',
                marginTop: '1rem'
              }}>
                {cartMessage}
              </div>
            )}
          </div>

          <div>
            <h3 style={{ fontSize: '1.25rem', marginBottom: '0.5rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Description</h3>
            <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
              {product.description || <span style={{ color: 'var(--color-text-muted)', fontStyle: 'italic' }}>No description available.</span>}
            </div>
          </div>

          {(product.brand || product.material || product.country_of_origin || product.manufacturer_info) && (
            <div>
              <h3 style={{ fontSize: '1.25rem', marginBottom: '0.5rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Product Information</h3>
              <ul style={{ listStyleType: 'none', padding: 0, margin: 0, lineHeight: 1.6, fontSize: '0.9375rem' }}>
                {product.brand && <li><strong>Brand:</strong> {product.brand}</li>}
                {product.material && <li><strong>Material:</strong> {product.material}</li>}
                {product.country_of_origin && <li><strong>Country of Origin:</strong> {product.country_of_origin}</li>}
                {product.manufacturer_info && <li><strong>Manufacturer / Importer:</strong> {product.manufacturer_info}</li>}
              </ul>
            </div>
          )}

          {(selectedVariant?.weight_g != null || selectedVariant?.length_cm != null || selectedVariant?.is_fragile) && (
            <div>
              <h3 style={{ fontSize: '1.25rem', marginBottom: '0.5rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Shipping Information</h3>
              <ul style={{ listStyleType: 'none', padding: 0, margin: 0, lineHeight: 1.6, fontSize: '0.9375rem' }}>
                {selectedVariant.weight_g != null && <li><strong>Weight:</strong> {selectedVariant.weight_g} g</li>}
                {selectedVariant.length_cm != null && <li><strong>Dimensions:</strong> {selectedVariant.length_cm} x {selectedVariant.width_cm} x {selectedVariant.height_cm} cm</li>}
                {selectedVariant.is_fragile && <li style={{ color: '#92400E', fontWeight: 600 }}>Fragile Item</li>}
              </ul>
            </div>
          )}

          <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', marginTop: 'auto' }}>
            <p>SKU: {currentSku || 'N/A'}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
