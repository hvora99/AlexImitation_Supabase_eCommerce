import React from 'react';

interface ProductEmptyStateProps {
  isFiltering?: boolean;
}

export default function ProductEmptyState({ isFiltering = false }: ProductEmptyStateProps) {
  return (
    <div className="empty-state-container">
      <div className="empty-state-icon">
        {isFiltering ? (
          <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="11" cy="11" r="8"></circle>
            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            <line x1="9" y1="9" x2="13" y2="13"></line>
            <line x1="13" y1="9" x2="9" y2="13"></line>
          </svg>
        ) : (
          <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path>
            <polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline>
            <line x1="12" y1="22.08" x2="12" y2="12"></line>
          </svg>
        )}
      </div>
      <h3 className="empty-state-title">
        {isFiltering ? "No products found" : "Catalogue empty"}
      </h3>
      <p className="empty-state-desc" style={{ marginBottom: isFiltering ? "1.5rem" : 0 }}>
        {isFiltering
          ? "We couldn't find any products matching your current filters and search criteria. Try adjusting them."
          : "We are currently updating our catalogue with new wholesale items. Please check back later!"}
      </p>
      {isFiltering && (
        <button className="btn btn-secondary" onClick={() => window.location.reload()}>
          Clear Filters
        </button>
      )}
    </div>
  );
}
