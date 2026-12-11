'use client';

import React from 'react';
import Link from 'next/link';
import { Product } from '@/types/product';
import { CATEGORIES } from '@/config/categories';
import { useCart } from '@/context/CartContext';
import { formatCurrency, formatUnitLabel } from '@/lib/format';

interface ProductCardProps {
  product: Product;
}

export default function ProductCard({ product }: ProductCardProps) {
  const category = CATEGORIES.find(c => c.id === product.categoryId);
  const { addToCart } = useCart();

  const activeVariants = product.variants?.filter(v => v.isActive) || [];
  const isVariable = product.productType === 'variable';

  const handleAddToCart = (e: React.MouseEvent) => {
    e.preventDefault();
    if (!isVariable && activeVariants.length === 1 && product.stockQuantity >= activeVariants[0].moq) {
      addToCart(product.id, activeVariants[0].id, activeVariants[0].moq, activeVariants[0].stockQuantity);
    }
  };

  const defaultVariant = activeVariants.find(v => v.isDefault) || activeVariants[0];
  const moq = defaultVariant?.moq || 1;
  const unit = defaultVariant?.unit_of_sale || 'piece';

  return (
    <div className="product-card">
      <Link href={`/products/${product.slug}`} className="product-image-placeholder" aria-label={`View details for ${product.name}`}>
        {product.imageUrls && product.imageUrls.length > 0 ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            src={product.imageUrls[0]}
            alt={product.name}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            loading="lazy"
          />
        ) : (
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.5">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
            <circle cx="8.5" cy="8.5" r="1.5"></circle>
            <polyline points="21 15 16 10 5 21"></polyline>
          </svg>
        )}
      </Link>
      <div className="product-info">
        {category && <div className="product-category">{category.title}</div>}
        <h3 className="product-title">
          <Link href={`/products/${product.slug}`} style={{ color: 'inherit' }}>
            {product.name}
          </Link>
        </h3>
        <div className="product-price">
          {formatCurrency(product.price)} <span style={{ fontSize: '0.875rem', fontWeight: 400 }}>per {unit}</span>
          {product.compareAtPrice && (
            <span className="product-compare-price">{formatCurrency(product.compareAtPrice)}</span>
          )}
        </div>
        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
          {defaultVariant?.pieces_per_unit && defaultVariant.pieces_per_unit > 1 ? `${defaultVariant.pieces_per_unit} pcs / ${unit} • ` : ''}MOQ: {moq} {formatUnitLabel(unit, moq)}
        </div>
        {isVariable ? (
          <Link
            href={`/products/${product.slug}`}
            style={{
              marginTop: '0.75rem',
              width: '100%',
              padding: '0.5rem',
              backgroundColor: 'var(--color-primary)',
              color: 'white',
              border: 'none',
              borderRadius: '4px',
              cursor: 'pointer',
              fontWeight: 500,
              fontSize: '0.875rem',
              textAlign: 'center',
              display: 'inline-block'
            }}
          >
            Select Options
          </Link>
        ) : (
          <button
            onClick={handleAddToCart}
            disabled={product.stockQuantity < moq}
            style={{
              marginTop: '0.75rem',
              width: '100%',
              padding: '0.5rem',
              backgroundColor: product.stockQuantity < moq ? '#F3F4F6' : 'var(--color-primary)',
              color: product.stockQuantity < moq ? '#9CA3AF' : 'white',
              border: 'none',
              borderRadius: '4px',
              cursor: product.stockQuantity < moq ? 'not-allowed' : 'pointer',
              fontWeight: 500,
              fontSize: '0.875rem'
            }}
          >
            {product.stockQuantity < moq ? 'Out of Stock' : 'Add to Cart'}
          </button>
        )}
      </div>
    </div>
  );
}
