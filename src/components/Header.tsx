"use client";
import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import Logo from './Logo';
import { useCart } from '@/context/CartContext';
import NotificationBell from './NotificationBell';
import AccountIcon from './AccountIcon';
import type { Category } from '@/config/categories';

export default function Header({ categories = [] }: { categories?: Category[] }) {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const { cartCount, isHydrated } = useCart();
  const pathname = usePathname();

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  if (pathname?.startsWith('/admin')) {
    return null;
  }

  return (
    <>
      <div className="announcement-strip">
        <p>Everyday essentials at wholesale prices</p>
      </div>
      <header className="site-header">
        <div className="container header-container">
          <div className="header-left">
            <div className="header-logo">
              <Logo />
            </div>
            <div className="brand-text">
              <span className="brand-name">ALEX IMITATION</span>
              <span className="brand-tagline">Wholesale Prices for Everyday Needs</span>
            </div>
          </div>

          <nav className={`main-nav ${isMobileMenuOpen ? 'open' : ''}`}>
            <ul>
              <li><Link href="/">Home</Link></li>
              <li><Link href="/products">All Products</Link></li>
              {categories.map(category => (
                <li key={category.id}><Link href={`/categories/${category.slug}`}>{category.title}</Link></li>
              ))}
              <li><Link href="/about">About Us</Link></li>
              <li><Link href="/contact">Contact</Link></li>
            </ul>
          </nav>

          <div className="header-controls">
            <form action="/products" method="GET" style={{ display: 'flex', alignItems: 'center', backgroundColor: 'var(--color-bg-cream)', borderRadius: '24px', overflow: 'hidden', border: '1px solid var(--color-border)' }}>
              <input
                type="text"
                name="search"
                placeholder="Search products..."
                aria-label="Search products"
                style={{ border: 'none', background: 'transparent', padding: '0.5rem 1rem', outline: 'none', width: '200px', fontSize: '0.875rem' }}
              />
              <button type="submit" aria-label="Search" className="icon-btn" style={{ borderRadius: 0, width: '48px' }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
              </button>
            </form>
            <AccountIcon />
            <NotificationBell />
            <Link href="/cart" aria-label="Shopping Cart" className="icon-btn" style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg>
              {mounted && isHydrated && cartCount > 0 && (
                <span style={{
                  position: 'absolute',
                  top: '-4px',
                  right: '-8px',
                  backgroundColor: 'var(--color-primary-dark)',
                  color: 'white',
                  fontSize: '0.7rem',
                  fontWeight: 'bold',
                  borderRadius: '10px',
                  minWidth: '18px',
                  height: '18px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '0 4px',
                  lineHeight: 1
                }}>
                  {cartCount > 99 ? '99+' : cartCount}
                </span>
              )}
            </Link>
            <button
              className="mobile-menu-toggle icon-btn"
              aria-label="Toggle Menu"
              onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            >
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                {isMobileMenuOpen ? (
                  <>
                    <line x1="18" y1="6" x2="6" y2="18"></line>
                    <line x1="6" y1="6" x2="18" y2="18"></line>
                  </>
                ) : (
                  <>
                    <line x1="3" y1="12" x2="21" y2="12"></line>
                    <line x1="3" y1="6" x2="21" y2="6"></line>
                    <line x1="3" y1="18" x2="21" y2="18"></line>
                  </>
                )}
              </svg>
            </button>
          </div>
        </div>
      </header>
    </>
  );
}
