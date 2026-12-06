"use client";
import React from 'react';
import { Category } from '@/config/categories';

export interface FilterState {
  categories: string[];
  minPrice: string;
  maxPrice: string;
}

interface ProductFiltersProps {
  filters: FilterState;
  onChange: (filters: FilterState) => void;
  categories: Category[];
  hideCategoryFilter?: boolean;
}

export default function ProductFilters({ filters, onChange, categories, hideCategoryFilter = false }: ProductFiltersProps) {

  const handleCategoryChange = (categoryId: string) => {
    const newCategories = filters.categories.includes(categoryId)
      ? filters.categories.filter(id => id !== categoryId)
      : [...filters.categories, categoryId];
    onChange({ ...filters, categories: newCategories });
  };

  const handlePriceChange = (field: 'minPrice' | 'maxPrice', value: string) => {
    onChange({ ...filters, [field]: value });
  };

  const handleClear = () => {
    onChange({ categories: [], minPrice: '', maxPrice: '' });
  };

  const hasActiveFilters = filters.categories.length > 0 || filters.minPrice !== '' || filters.maxPrice !== '';

  return (
    <div className="surface" style={{ padding: '1.5rem', borderRadius: 'var(--border-radius)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
        <h3 style={{ color: 'var(--color-primary-dark)' }}>Filters</h3>
        {hasActiveFilters && (
          <button
            onClick={handleClear}
            style={{ fontSize: '0.875rem', color: 'var(--color-accent-coral)', textDecoration: 'underline' }}
          >
            Clear All
          </button>
        )}
      </div>

      {!hideCategoryFilter && (
        <div className="filter-group">
          <h4>Categories</h4>
          {categories.map(cat => (
            <label key={cat.id} className="filter-label">
              <input
                type="checkbox"
                checked={filters.categories.includes(cat.id)}
                onChange={() => handleCategoryChange(cat.id)}
              />
              <span>{cat.title}</span>
            </label>
          ))}
        </div>
      )}

      <div className="filter-group">
        <h4>Price Range</h4>
        <div className="price-inputs">
          <input
            type="number"
            placeholder="Min"
            min="0"
            value={filters.minPrice}
            onChange={(e) => handlePriceChange('minPrice', e.target.value)}
            aria-label="Minimum price"
          />
          <span>-</span>
          <input
            type="number"
            placeholder="Max"
            min="0"
            value={filters.maxPrice}
            onChange={(e) => handlePriceChange('maxPrice', e.target.value)}
            aria-label="Maximum price"
          />
        </div>
      </div>
    </div>
  );
}
