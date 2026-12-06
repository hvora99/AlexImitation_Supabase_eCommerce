'use client';

import { useState, useEffect, useRef, KeyboardEvent } from 'react';
import Link from 'next/link';
import { useRouter, usePathname } from 'next/navigation';
import { createClient } from '@/utils/supabase/client';
import { checkAdminStatus } from './actions';
import type { User } from '@supabase/supabase-js';

export default function AccountIcon() {
  const [isOpen, setIsOpen] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const router = useRouter();
  const pathname = usePathname();
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let isMounted = true;
    const supabase = createClient();

    const fetchUser = async () => {
      const { data } = await supabase.auth.getUser();
      const activeUser = data.user;

      if (!isMounted) return;

      if (activeUser) {
        setUser(activeUser);
        const isAdminCheck = await checkAdminStatus();

        if (isMounted) {
          setIsAdmin(isAdminCheck);
          setIsLoading(false);
        }
      } else {
        if (isMounted) {
          setUser(null);
          setIsAdmin(false);
          setIsLoading(false);
        }
      }
    };

    fetchUser();

    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (!isMounted) return;

      if (event === 'SIGNED_OUT') {
        setUser(null);
        setIsAdmin(false);
        router.refresh();
      } else if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        fetchUser();
        router.refresh();
      }
    });

    return () => {
      isMounted = false;
      authListener.subscription.unsubscribe();
    };
  }, [pathname, router]);

  useEffect(() => {
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        setIsOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  if (isLoading) {
    return (
      <div className="icon-btn" style={{ position: 'relative' }}>
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
      </div>
    );
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setIsOpen(!isOpen);
    }
  };

  return (
    <div style={{ position: 'relative' }} ref={dropdownRef}>
      <button
        className="icon-btn"
        onClick={() => setIsOpen(!isOpen)}
        onKeyDown={handleKeyDown}
        aria-label="Account menu"
        aria-expanded={isOpen}
        aria-haspopup="true"
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
      </button>

      {isOpen && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 40 }}
            onClick={() => setIsOpen(false)}
            aria-hidden="true"
          />
          <div
            className="surface"
            role="menu"
            style={{
              position: 'absolute',
              top: '100%',
              right: 0,
              marginTop: '0.5rem',
              width: '200px',
              zIndex: 50,
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)'
            }}
          >
            {user ? (
              <>
                <div style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)' }}>
                  <p style={{ fontSize: '0.875rem', fontWeight: 500, margin: 0 }}>Signed in as</p>
                  <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', margin: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{user.email}</p>
                </div>
                <div style={{ padding: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                  <Link href="/account" className="btn btn-secondary" role="menuitem" style={{ textAlign: 'left', border: 'none', padding: '0.5rem 1rem', background: 'transparent', justifyContent: 'flex-start', color: 'var(--color-text)' }} onClick={() => setIsOpen(false)}>Dashboard</Link>
                  <Link href="/account/orders" className="btn btn-secondary" role="menuitem" style={{ textAlign: 'left', border: 'none', padding: '0.5rem 1rem', background: 'transparent', justifyContent: 'flex-start', color: 'var(--color-text)' }} onClick={() => setIsOpen(false)}>My Orders</Link>
                  <Link href="/account/profile" className="btn btn-secondary" role="menuitem" style={{ textAlign: 'left', border: 'none', padding: '0.5rem 1rem', background: 'transparent', justifyContent: 'flex-start', color: 'var(--color-text)' }} onClick={() => setIsOpen(false)}>My Profile</Link>
                  <Link href="/account/addresses" className="btn btn-secondary" role="menuitem" style={{ textAlign: 'left', border: 'none', padding: '0.5rem 1rem', background: 'transparent', justifyContent: 'flex-start', color: 'var(--color-text)' }} onClick={() => setIsOpen(false)}>Saved Addresses</Link>
                  <Link href="/account/notifications" className="btn btn-secondary" role="menuitem" style={{ textAlign: 'left', border: 'none', padding: '0.5rem 1rem', background: 'transparent', justifyContent: 'flex-start', color: 'var(--color-text)' }} onClick={() => setIsOpen(false)}>Notifications</Link>

                  {isAdmin && (
                    <>
                      <hr style={{ margin: '0.25rem 0', borderColor: 'var(--color-border)' }} />
                      <Link href="/admin" className="btn btn-secondary" role="menuitem" style={{ textAlign: 'left', border: 'none', padding: '0.5rem 1rem', background: 'transparent', justifyContent: 'flex-start', color: 'var(--color-primary-dark)' }} onClick={() => setIsOpen(false)}>Admin Panel</Link>
                    </>
                  )}

                  <hr style={{ margin: '0.25rem 0', borderColor: 'var(--color-border)' }} />
                  <button
                    onClick={async () => {
                      const supabase = createClient();
                      await supabase.auth.signOut();
                      setIsOpen(false);
                      router.push('/login');
                      router.refresh();
                    }}
                    className="btn btn-secondary"
                    role="menuitem"
                    style={{ width: '100%', textAlign: 'left', border: 'none', padding: '0.5rem 1rem', background: 'transparent', justifyContent: 'flex-start', color: '#B91C1C' }}
                  >
                    Sign Out
                  </button>
                </div>
              </>
            ) : (
              <div style={{ padding: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                <Link href="/login" className="btn btn-primary" role="menuitem" style={{ padding: '0.5rem 1rem', justifyContent: 'center' }} onClick={() => setIsOpen(false)}>
                  Login
                </Link>
                <Link href="/signup" className="btn btn-secondary" role="menuitem" style={{ padding: '0.5rem 1rem', justifyContent: 'center', background: 'transparent', border: 'none' }} onClick={() => setIsOpen(false)}>
                  Create Account
                </Link>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
