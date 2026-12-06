'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { Category } from '@/config/categories';

export default function Footer({ categories = [] }: { categories?: Category[] }) {
  const pathname = usePathname();

  if (pathname?.startsWith('/admin')) {
    return null;
  }
  return (
    <footer className="site-footer">
      <div className="container footer-container">
        <div className="footer-brand">
          <h2 className="footer-title">ALEX IMITATION</h2>
          <p className="footer-tagline">Wholesale Prices for Everyday Needs</p>
        </div>
        <div className="footer-links">
          <div className="footer-column">
            <h3>Navigation</h3>
            <ul>
              <li><Link href="/">Home</Link></li>
              <li><Link href="/products">All Products</Link></li>
              <li><Link href="/about">About Us</Link></li>
              <li><Link href="/contact">Contact</Link></li>
            </ul>
          </div>
          <div className="footer-column">
            <h3>Categories</h3>
            <ul>
              {categories.map(category => (
                <li key={category.id}><Link href={`/categories/${category.slug}`}>{category.title}</Link></li>
              ))}
            </ul>
          </div>
          <div className="footer-column">
            <h3>Policies</h3>
            <ul>
              <li><Link href="/privacy-policy">Privacy Policy</Link></li>
              <li><Link href="/terms">Terms and Conditions</Link></li>
              <li><Link href="/shipping-policy">Shipping Policy</Link></li>
              <li><Link href="/cancellation-policy">Cancellation Policy</Link></li>
              <li><Link href="/return-policy">Returns & Refunds</Link></li>
            </ul>
          </div>
        </div>
      </div>
      <div className="footer-bottom">
        <div className="container">
          <p>&copy; 2026 Alex Imitation. All rights reserved.</p>
        </div>
      </div>
    </footer>
  );
}
