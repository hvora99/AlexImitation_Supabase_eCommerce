'use client';
import React, { useState } from 'react';
import Link from 'next/link';
import AdminNotificationBell from './AdminNotificationBell';
import { usePathname, useRouter } from 'next/navigation';
import { createClient } from '@/utils/supabase/client';

export default function AdminHeader({ email }: { email: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);

  // Create breadcrumbs based on pathname
  const paths = pathname?.split('/').filter(p => p) || [];

  const handleSignOut = async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push('/admin/login');
  };

  return (
    <header style={{
      backgroundColor: 'var(--color-surface)',
      borderBottom: '1px solid var(--color-border)',
      height: '64px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '0 2rem',
      position: 'sticky',
      top: 0,
      zIndex: 10
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
        {paths.map((path, index) => {
          const isLast = index === paths.length - 1;
          const label = path.charAt(0).toUpperCase() + path.slice(1);
          return (
            <React.Fragment key={path}>
              <span style={{ color: isLast ? 'var(--color-primary-dark)' : 'inherit', fontWeight: isLast ? 600 : 400 }}>
                {label}
              </span>
              {!isLast && <span>/</span>}
            </React.Fragment>
          );
        })}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem' }}>
        <AdminNotificationBell />

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', position: 'relative' }} onClick={() => setMenuOpen(!menuOpen)}>
          <div style={{
            width: '32px',
            height: '32px',
            borderRadius: '50%',
            backgroundColor: 'var(--color-bg-cream)',
            color: 'var(--color-primary-dark)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: 'bold',
            fontSize: '0.875rem'
          }}>
            {email.charAt(0).toUpperCase()}
          </div>
          <span style={{ fontSize: '0.875rem', fontWeight: 500, color: 'var(--color-primary-dark)' }}>{email}</span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>

          {menuOpen && (
            <div style={{
              position: 'absolute',
              top: '100%',
              right: 0,
              marginTop: '0.5rem',
              backgroundColor: 'var(--color-surface)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--border-radius)',
              boxShadow: 'var(--box-shadow)',
              minWidth: '150px',
              overflow: 'hidden'
            }}>
              <div style={{ padding: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                <Link href="/" className="btn btn-secondary" style={{ textAlign: 'left', border: 'none', padding: '0.5rem 1rem', background: 'transparent', justifyContent: 'flex-start', color: 'var(--color-text)' }}>
                  View Store
                </Link>
                <Link href="/account" className="btn btn-secondary" style={{ textAlign: 'left', border: 'none', padding: '0.5rem 1rem', background: 'transparent', justifyContent: 'flex-start', color: 'var(--color-text)' }}>
                  My Account
                </Link>
                <hr style={{ margin: '0.25rem 0', borderColor: 'var(--color-border)' }} />
                <button
                  onClick={handleSignOut}
                  style={{ width: '100%', padding: '0.5rem 1rem', textAlign: 'left', color: '#D9534F', fontSize: '0.875rem', fontWeight: 500, background: 'transparent', border: 'none', cursor: 'pointer' }}
                >
                  Sign Out
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}