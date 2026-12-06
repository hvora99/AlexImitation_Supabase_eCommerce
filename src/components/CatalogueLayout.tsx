"use client";
import React, { useState } from 'react';
import Breadcrumbs from './Breadcrumbs';
import ProductFilters, { FilterState } from './ProductFilters';
import ProductSort, { SortOption } from './ProductSort';
import ProductSearch from './ProductSearch';
import ProductGrid from './ProductGrid';
import { Product } from '@/types/product';
import { Category } from '@/config/categories';
import { useSearchParams, useRouter, usePathname } from 'next/navigation';

interface CatalogueLayoutProps {
  title: string;
  description: string;
  breadcrumbs: { label: string; href?: string }[];
  initialProducts: Product[];
  categories: Category[];
  hideCategoryFilter?: boolean;
  error?: string | null;
}

export default function CatalogueLayout({
  title,
  description,
  breadcrumbs,
  initialProducts,
  categories,
  hideCategoryFilter = false,
  error = null
}: CatalogueLayoutProps) {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const defaultSearch = searchParams?.get('search') || '';

  const [isMobileFilterOpen, setIsMobileFilterOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState(defaultSearch);
  const [lastDefaultSearch, setLastDefaultSearch] = useState(defaultSearch);

  if (defaultSearch !== lastDefaultSearch) {
    setSearchQuery(defaultSearch);
    setLastDefaultSearch(defaultSearch);
  }

  const handleSearchChange = (val: string) => {
    setSearchQuery(val);

    // Update URL without reloading the page, to keep it copy-pasteable
    const params = new URLSearchParams(searchParams?.toString() || '');
    if (val) {
      params.set('search', val);
    } else {
      params.delete('search');
    }
    router.replace(`${pathname}?${params.toString()}`);
  };
  const [sortOption, setSortOption] = useState<SortOption>('featured');
  const [filters, setFilters] = useState<FilterState>({
    categories: [],
    minPrice: '',
    maxPrice: ''
  });

  // Client-side filtering and sorting
  let filteredProducts = [...initialProducts];

  // 1. Search
  if (searchQuery) {
    const query = searchQuery.toLowerCase();
    filteredProducts = filteredProducts.filter(p => {
      const matchName = p.name.toLowerCase().includes(query);
      const matchSku = p.sku ? String(p.sku).toLowerCase().includes(query) : false;
      const matchVariantSku = p.variants ? p.variants.some(v => v.sku && String(v.sku).toLowerCase().includes(query)) : false;
      return matchName || matchSku || matchVariantSku;
    });
  }

  // 2. Filters
  if (filters.categories.length > 0) {
    filteredProducts = filteredProducts.filter(p => filters.categories.includes(p.categoryId));
  }
  if (filters.minPrice !== '') {
    filteredProducts = filteredProducts.filter(p => p.price >= parseFloat(filters.minPrice));
  }
  if (filters.maxPrice !== '') {
    filteredProducts = filteredProducts.filter(p => p.price <= parseFloat(filters.maxPrice));
  }

  // 3. Sort
  if (sortOption === 'price-asc') {
    filteredProducts.sort((a, b) => a.price - b.price);
  } else if (sortOption === 'price-desc') {
    filteredProducts.sort((a, b) => b.price - a.price);
  }

  const isFiltering = searchQuery !== '' || filters.categories.length > 0 || filters.minPrice !== '' || filters.maxPrice !== '';

  return (
    <div className="container section-padding">
      <Breadcrumbs items={breadcrumbs} />

      <div className="catalogue-header">
        <h1 className="section-title" style={{ marginBottom: '0.5rem' }}>{title}</h1>
        <p style={{ color: 'var(--color-text-muted)' }}>{description}</p>

        <div className="catalogue-header-actions">
          <ProductSearch value={searchQuery} onChange={handleSearchChange} />

          <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
            <span style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
              {filteredProducts.length} result{filteredProducts.length !== 1 ? 's' : ''}
            </span>
            <ProductSort value={sortOption} onChange={setSortOption} />
            <button
              className="btn btn-secondary mobile-filter-toggle"
              onClick={() => setIsMobileFilterOpen(!isMobileFilterOpen)}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: '0.5rem' }}>
                <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"></polygon>
              </svg>
              Filters
            </button>
          </div>
        </div>
      </div>

      <div className="catalogue-container">
        <aside className={`catalogue-sidebar ${isMobileFilterOpen ? 'open' : ''}`}>
          <ProductFilters
            filters={filters}
            onChange={setFilters}
            categories={categories}
            hideCategoryFilter={hideCategoryFilter}
          />
        </aside>

        <main className="catalogue-main">
          {error ? (
            <div className="empty-state-container surface" style={{ padding: '3rem', textAlign: 'center' }}>
              <div style={{ color: 'var(--color-accent-coral)', marginBottom: '1rem' }}>
                <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="10"></circle>
                  <line x1="12" y1="8" x2="12" y2="12"></line>
                  <line x1="12" y1="16" x2="12.01" y2="16"></line>
                </svg>
              </div>
              <h3 style={{ fontSize: '1.25rem', marginBottom: '0.5rem' }}>Unable to load catalogue</h3>
              <p style={{ color: 'var(--color-text-muted)' }}>{error}</p>
            </div>
          ) : (
            <ProductGrid products={filteredProducts} isFiltering={isFiltering} />
          )}
        </main>
      </div>
    </div>
  );
}
