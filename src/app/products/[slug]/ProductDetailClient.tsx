'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Product } from '@/types/product';
import { CATEGORIES } from '@/config/categories';
import { useCart } from '@/context/CartContext';
import { formatCurrency } from '@/lib/format';

interface ProductDetailClientProps {
  product: Product;
}

export default function ProductDetailClient({ product }: ProductDetailClientProps) {
  const { addToCart, cartItems, isHydrated } = useCart();
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [rawQuantity, setRawQuantity] = useState(1);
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
  };

  const selectedVariant = isVariable ? activeVariants.find(variant => {
    return Object.keys(attributeOptions).every(key => variant.attributes[key] === selectedAttributes[key]);
  }) : activeVariants[0];

  const currentPrice = selectedVariant ? selectedVariant.price : null;
  const currentComparePrice = selectedVariant ? selectedVariant.compareAtPrice : null;
  const currentStock = selectedVariant ? selectedVariant.stockQuantity : 0;
  const currentSku = selectedVariant ? selectedVariant.sku : null;

  const currentQuantityInCart = cartItems.find(item => item.variantId === selectedVariant?.id)?.quantity || 0;
  const maxSelectable = currentStock > 0 ? Math.max(0, currentStock - currentQuantityInCart) : 0;
  const quantity = Math.min(Math.max(1, rawQuantity), maxSelectable || 1);

  const isAddToCartDisabled =
    !isHydrated ||
    !selectedVariant ||
    !selectedVariant.isActive ||
    currentStock < 1 ||
    maxSelectable < 1;

  const handleQuantityChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let val = parseInt(e.target.value, 10);
    if (isNaN(val) || val < 1) val = 1;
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
            {product.imageUrls && product.imageUrls.length > 0 ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={product.imageUrls[selectedImageIndex]}
                alt={`${product.name} - Image ${selectedImageIndex + 1}`}
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : (
              <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.5">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                <circle cx="8.5" cy="8.5" r="1.5"></circle>
                <polyline points="21 15 16 10 5 21"></polyline>
              </svg>
            )}
          </div>

          {product.imageUrls && product.imageUrls.length > 1 && (
            <div style={{ display: 'flex', gap: '0.5rem', overflowX: 'auto', paddingBottom: '0.5rem' }}>
              {product.imageUrls.map((url, idx) => (
                <button
                  key={idx}
                  onClick={() => setSelectedImageIndex(idx)}
                  style={{
                    width: '80px',
                    height: '80px',
                    flexShrink: 0,
                    border: selectedImageIndex === idx ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
                    borderRadius: '4px',
                    overflow: 'hidden',
                    padding: 0,
                    cursor: 'pointer'
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Product Info */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          <div>
            <h1 style={{ fontSize: '2rem', marginBottom: '0.5rem', color: 'var(--color-primary-dark)' }}>{product.name}</h1>
            <div style={{ fontSize: '1.5rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '1rem' }}>
              {currentPrice !== null ? formatCurrency(currentPrice) : 'Unavailable'}
              {currentComparePrice !== null && (
                <span style={{ fontSize: '1rem', textDecoration: 'line-through', color: 'var(--color-text-muted)', fontWeight: 400 }}>
                  {formatCurrency(currentComparePrice)}
                </span>
              )}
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
                <label htmlFor="quantity" style={{ fontSize: '0.875rem', fontWeight: 500 }}>Quantity</label>
                <input
                  type="number"
                  id="quantity"
                  min="1"
                  max={maxSelectable || 1}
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
                {!isHydrated ? 'Loading...' : !selectedVariant ? 'Unavailable' : currentStock < 1 ? 'Out of Stock' : maxSelectable < 1 ? 'Max in Cart' : 'Add to Cart'}
              </button>
            </div>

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

          <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', marginTop: 'auto' }}>
            <p>SKU: {currentSku || 'N/A'}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
