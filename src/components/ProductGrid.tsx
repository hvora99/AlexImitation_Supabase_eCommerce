import React from 'react';
import { Product } from '@/types/product';
import ProductCard from './ProductCard';
import ProductEmptyState from './ProductEmptyState';

interface ProductGridProps {
  products: Product[];
  isFiltering?: boolean;
}

export default function ProductGrid({ products, isFiltering = false }: ProductGridProps) {
  if (!products || products.length === 0) {
    return <ProductEmptyState isFiltering={isFiltering} />;
  }

  return (
    <div className="product-grid">
      {products.map(product => (
        <ProductCard key={product.id} product={product} />
      ))}
    </div>
  );
}
