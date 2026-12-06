'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createClient } from '@/utils/supabase/client';

export default function NotificationBell() {
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    let isMounted = true;
    const supabase = createClient();

    async function checkNotifications() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        if (isMounted) setUnreadCount(null);
        return;
      }

      const { count } = await supabase
        .from('customer_notifications')
        .select('id', { count: 'exact', head: true })
        .is('read_at', null);

      if (isMounted) setUnreadCount(count);
    }

    checkNotifications();

    // Listen for auth state changes to re-check
    const { data: authListener } = supabase.auth.onAuthStateChange((event) => {
      if (!isMounted) return;
      if (event === 'SIGNED_OUT') {
        setUnreadCount(null);
        router.refresh();
      } else if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        checkNotifications();
        router.refresh();
      }
    });

    return () => {
      isMounted = false;
      authListener.subscription.unsubscribe();
    };
  }, [pathname, router]);

  if (unreadCount === null) {
      return null;
  }

  return (
    <Link href="/account/notifications" aria-label="Notifications" className="icon-btn" style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
        <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
      </svg>
      {unreadCount > 0 && (
        <span style={{
          position: 'absolute',
          top: '-2px',
          right: '-4px',
          backgroundColor: 'var(--color-primary)',
          color: 'white',
          fontSize: '0.65rem',
          fontWeight: 'bold',
          borderRadius: '10px',
          minWidth: '16px',
          height: '16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '0 4px',
          lineHeight: 1
        }}>
          {unreadCount > 99 ? '99+' : unreadCount}
        </span>
      )}
    </Link>
  );
}
