'use client';
import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import Image from 'next/image';

export default function AdminSidebar() {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);

  const links = [
    { name: 'Dashboard', href: '/admin', icon: 'M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' },
    { name: 'Products', href: '/admin/products', icon: 'M20 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z' },
    { name: 'Categories', href: '/admin/categories', icon: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z' },
    { name: 'Orders', href: '/admin/orders', icon: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6' },
    { name: 'Shipping Settings', href: '/admin/shipping', icon: 'M1 3h15v13H1z M16 8h4l3 3v5h-7V8z M5.5 18.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M18.5 18.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z' },
    { name: 'Inventory', href: '/admin/products', icon: 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z' },
    { name: 'Shipments', href: '/admin/orders?status=processing_packed', icon: 'M5 13l4 4L19 7' },
    { name: 'Returns & Refunds', href: '/admin/orders?status=return_requested', icon: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8 M3 3v5h5' },
  ];

  return (
    <aside style={{
      width: collapsed ? '80px' : '240px',
      backgroundColor: 'var(--color-primary)',
      color: 'var(--color-surface)',
      transition: 'width 0.3s ease',
      display: 'flex',
      flexDirection: 'column',
      borderRight: '1px solid var(--color-primary-dark)'
    }}>
      <div style={{
        padding: '1.5rem',
        display: 'flex',
        alignItems: 'center',
        justifyContent: collapsed ? 'center' : 'space-between',
        borderBottom: '1px solid rgba(255, 255, 255, 0.1)'
      }}>
        {!collapsed && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', backgroundColor: 'var(--color-surface)', padding: '0.5rem', borderRadius: '4px' }}>
            <Image
              src="/images/brand/alex-imitation-logo.png"
              alt="Alex Imitation Logo"
              width={120}
              height={32}
              style={{ objectFit: 'contain' }}
            />
            <span style={{ fontSize: '0.65rem', fontWeight: 800, color: 'var(--color-primary-dark)', letterSpacing: '0.5px', marginTop: '0.25rem' }}>ALEX IMITATION</span>
          </div>
        )}
        <button
          onClick={() => setCollapsed(!collapsed)}
          style={{ color: 'var(--color-surface)', opacity: 0.8, display: 'flex' }}
          aria-label="Toggle Sidebar"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="3" y1="12" x2="21" y2="12"></line>
            <line x1="3" y1="6" x2="21" y2="6"></line>
            <line x1="3" y1="18" x2="21" y2="18"></line>
          </svg>
        </button>
      </div>

      <nav style={{ flex: 1, padding: '1.5rem 0', overflowY: 'auto' }}>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {links.map(link => {
            let isActive = false;

            if (link.name === 'Dashboard') {
              isActive = pathname === '/admin';
            } else if (link.name === 'Products') {
              isActive = pathname?.startsWith('/admin/products');
            } else if (link.name === 'Categories') {
              isActive = pathname?.startsWith('/admin/categories');
            } else if (link.name === 'Orders') {
              isActive = pathname?.startsWith('/admin/orders');
            } else if (link.name === 'Shipping Settings') {
              isActive = pathname?.startsWith('/admin/shipping');
            }

            // For Inventory, Shipments, Returns, we won't strictly highlight them if they share paths,
            // or we just let 'Orders' stay highlighted when on those pages.
            // This avoids useSearchParams issues.
            return (
              <li key={link.name}>
                <Link href={link.href} style={{
                  display: 'flex',
                  alignItems: 'center',
                  padding: '0.75rem 1.5rem',
                  color: 'var(--color-surface)',
                  textDecoration: 'none',
                  backgroundColor: isActive ? 'rgba(255, 255, 255, 0.1)' : 'transparent',
                  borderLeft: isActive ? '4px solid var(--color-accent-gold)' : '4px solid transparent',
                  transition: 'background-color 0.2s',
                  justifyContent: collapsed ? 'center' : 'flex-start'
                }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: isActive ? 1 : 0.7 }}>
                    <path d={link.icon} />
                  </svg>
                  {!collapsed && <span style={{ marginLeft: '1rem', fontWeight: isActive ? 600 : 400 }}>{link.name}</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div style={{ padding: '1.5rem', borderTop: '1px solid rgba(255, 255, 255, 0.1)' }}>
        <Link href="/" style={{
          display: 'flex',
          alignItems: 'center',
          color: 'var(--color-accent-gold)',
          textDecoration: 'none',
          fontSize: '0.875rem',
          justifyContent: collapsed ? 'center' : 'flex-start'
        }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6 M15 3h6v6 M10 14L21 3" />
          </svg>
          {!collapsed && <span style={{ marginLeft: '1rem' }}>View Store</span>}
        </Link>
      </div>
    </aside>
  );
}