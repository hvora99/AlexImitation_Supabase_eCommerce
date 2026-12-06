"use client";
import React from 'react';

export type SortOption = 'featured' | 'price-asc' | 'price-desc';

interface ProductSortProps {
  value: SortOption;
  onChange: (value: SortOption) => void;
}

export default function ProductSort({ value, onChange }: ProductSortProps) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
      <label htmlFor="sort-select" style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Sort by:</label>
      <select
        id="sort-select"
        className="select-input"
        value={value}
        onChange={(e) => onChange(e.target.value as SortOption)}
      >
        <option value="featured">Featured</option>
        <option value="price-asc">Price: Low to High</option>
        <option value="price-desc">Price: High to Low</option>
      </select>
    </div>
  );
}
