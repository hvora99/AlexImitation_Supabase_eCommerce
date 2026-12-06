import Link from 'next/link';
import { getActiveCategories, getActiveProducts } from '@/lib/data';
import HeroCarousel from '@/components/HeroCarousel';
import ProductCard from '@/components/ProductCard';

export const instant = false;

export default async function Home() {
  const { data: categories, error: catError } = await getActiveCategories();
  const { data: products } = await getActiveProducts();

  const keychains = products.filter(p => p.categoryId === 'sample-keychain').slice(0, 4);
  const etinity = products.filter(p => p.categoryId === 'jjj').slice(0, 4);
  const newArrivals = products.slice(0, 4);

  return (
    <>
      <HeroCarousel />

      <section className="benefits-section" style={{ padding: '2rem 0', backgroundColor: 'var(--color-bg-main)' }}>
        <div className="container">
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '2rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent-gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3h12M6 8h12M6 13l8.5 8M6 13h3M9 13c6.667 0 6.667-10 0-10"></path></svg>
              <span style={{ fontWeight: 600, color: 'var(--color-primary-dark)' }}>Wholesale Prices</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent-gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
              <span style={{ fontWeight: 600, color: 'var(--color-primary-dark)' }}>Reliable Quality</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent-gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path></svg>
              <span style={{ fontWeight: 600, color: 'var(--color-primary-dark)' }}>Wide Range</span>
            </div>
          </div>
        </div>
      </section>

      <section id="categories" className="categories-section section-padding">
        <div className="container">
          <h2 className="section-title text-center">Shop by Category</h2>

          {catError ? (
            <div className="empty-state surface" style={{ margin: '0 auto', maxWidth: '600px' }}>
              <p style={{ color: 'var(--color-text-muted)' }}>{catError}</p>
            </div>
          ) : categories.length === 0 ? (
            <div className="empty-state surface" style={{ margin: '0 auto', maxWidth: '600px' }}>
              <p style={{ color: 'var(--color-text-muted)' }}>No categories currently available.</p>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '2rem' }}>
              <Link href="/categories/sample-keychain" className="category-image-card">
                <div className="category-image-wrapper">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/images/categories/category02.png" alt="Keychains" />
                </div>
                <div className="category-image-caption">
                  <h3>Keychains</h3>
                  <span>Explore Collection &rarr;</span>
                </div>
              </Link>
              <Link href="/categories/jjj" className="category-image-card">
                <div className="category-image-wrapper">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/images/categories/category01.png" alt="Etinity" />
                </div>
                <div className="category-image-caption">
                  <h3>Etinity Stationery</h3>
                  <span>Explore Collection &rarr;</span>
                </div>
              </Link>
            </div>
          )}
        </div>
      </section>

      {keychains.length > 0 && (
        <section className="popular-picks-section section-padding" style={{ backgroundColor: 'var(--color-surface)' }}>
          <div className="container">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem', flexWrap: 'wrap', gap: '1rem' }}>
              <h2 className="section-title" style={{ marginBottom: 0 }}>Featured Keychains</h2>
              <Link href="/categories/sample-keychain" style={{ color: 'var(--color-primary)', fontWeight: 600, textDecoration: 'none' }}>View All &rarr;</Link>
            </div>
            <div className="product-grid">
              {keychains.map(product => (
                <ProductCard key={product.id} product={product} />
              ))}
            </div>
          </div>
        </section>
      )}

      {newArrivals.length > 0 && (
        <section className="popular-picks-section section-padding" style={{ backgroundColor: 'var(--color-bg-main)' }}>
          <div className="container">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem', flexWrap: 'wrap', gap: '1rem' }}>
              <h2 className="section-title" style={{ marginBottom: 0 }}>New Arrivals</h2>
              <Link href="/products" style={{ color: 'var(--color-primary)', fontWeight: 600, textDecoration: 'none' }}>Shop All &rarr;</Link>
            </div>
            <div className="product-grid">
              {newArrivals.map(product => (
                <ProductCard key={product.id} product={product} />
              ))}
            </div>
          </div>
        </section>
      )}

      {etinity.length > 0 && (
        <section className="popular-picks-section section-padding" style={{ backgroundColor: 'var(--color-surface)' }}>
          <div className="container">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem', flexWrap: 'wrap', gap: '1rem' }}>
              <h2 className="section-title" style={{ marginBottom: 0 }}>Explore Etinity</h2>
              <Link href="/categories/jjj" style={{ color: 'var(--color-primary)', fontWeight: 600, textDecoration: 'none' }}>View All &rarr;</Link>
            </div>
            <div className="product-grid">
              {etinity.map(product => (
                <ProductCard key={product.id} product={product} />
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="promo-section section-padding" style={{ backgroundColor: 'var(--color-primary)', color: 'var(--color-surface)', textAlign: 'center' }}>
        <div className="container" style={{ maxWidth: '800px' }}>
          <h2 style={{ fontSize: '2.5rem', marginBottom: '1rem' }}>Ready to elevate your inventory?</h2>
          <p style={{ fontSize: '1.25rem', marginBottom: '2rem', opacity: 0.9 }}>Register for a wholesale account today and get access to our competitive pricing across all categories.</p>
          <div style={{ display: 'flex', justifyContent: 'center', gap: '1rem', flexWrap: 'wrap' }}>
            <Link href="/signup" className="btn btn-secondary" style={{ backgroundColor: 'var(--color-surface)', borderColor: 'var(--color-surface)' }}>Create Account</Link>
            <Link href="/contact" className="btn" style={{ color: 'var(--color-surface)', border: '2px solid var(--color-surface)' }}>Contact Sales</Link>
          </div>
        </div>
      </section>
    </>
  );
}
