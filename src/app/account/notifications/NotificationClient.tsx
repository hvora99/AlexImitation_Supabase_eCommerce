'use client';

import { useState } from 'react';
import { markAsRead, markAllAsRead } from './actions';
import Link from 'next/link';

type Notification = {
  id: string;
  order_id: string;
  event_type: string;
  message: { title: string; body: string };
  read_at: string | null;
  created_at: string;
};

export default function NotificationClient({ notifications, unreadCount }: { notifications: Notification[], unreadCount: number }) {
  const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set());
  const [loadingAll, setLoadingAll] = useState(false);

  const handleMarkAsRead = async (id: string) => {
    setLoadingIds(prev => new Set(prev).add(id));
    await markAsRead(id);
    setLoadingIds(prev => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const handleMarkAll = async () => {
    setLoadingAll(true);
    await markAllAsRead();
    setLoadingAll(false);
  };

  return (
    <div className="surface" style={{ padding: '2rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem' }}>
        <h1 style={{ fontSize: '1.5rem', margin: 0 }}>Notifications</h1>
        {unreadCount > 0 && (
          <button
            onClick={handleMarkAll}
            disabled={loadingAll}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--color-primary)',
              fontWeight: 500,
              cursor: 'pointer',
              opacity: loadingAll ? 0.7 : 1
            }}
          >
            Mark all as read
          </button>
        )}
      </div>

      {notifications.length === 0 ? (
        <div style={{ padding: '3rem 0', textAlign: 'center', color: 'var(--color-text-muted)' }}>
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" style={{ marginBottom: '1rem', opacity: 0.5 }}>
            <path d="M22 17H2a3 3 0 0 0 3-3V9a7 7 0 0 1 14 0v5a3 3 0 0 0 3 3zm-8.27 4a2 2 0 0 1-3.46 0"></path>
          </svg>
          <p>You have no notifications yet.</p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {notifications.map(n => {
            const isLoading = loadingIds.has(n.id);
            const isUnread = !n.read_at;

            return (
              <div
                key={n.id}
                style={{
                  padding: '1.5rem',
                  border: '1px solid var(--color-border)',
                  borderRadius: '8px',
                  backgroundColor: isUnread ? 'var(--color-surface-hover)' : 'transparent',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: '1rem',
                  opacity: isLoading ? 0.7 : 1
                }}
              >
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.5rem' }}>
                    {isUnread && <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: 'var(--color-primary)', display: 'inline-block' }}></span>}
                    <h3 style={{ margin: 0, fontSize: '1.125rem' }}>{n.message.title}</h3>
                  </div>
                  <p style={{ margin: '0 0 1rem 0', color: 'var(--color-text-muted)', lineHeight: 1.5 }}>{n.message.body}</p>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem', fontSize: '0.875rem' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>{new Date(n.created_at).toLocaleString()}</span>
                    {n.order_id && (
                      <Link href={`/account/orders/${n.order_id}`} style={{ color: 'var(--color-primary)', textDecoration: 'none', fontWeight: 500 }}>
                        View Order
                      </Link>
                    )}
                  </div>
                </div>
                {isUnread && (
                  <button
                    onClick={() => handleMarkAsRead(n.id)}
                    disabled={isLoading}
                    style={{
                      background: 'none',
                      border: '1px solid var(--color-border)',
                      borderRadius: '4px',
                      padding: '0.5rem 1rem',
                      fontSize: '0.875rem',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    Mark as read
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
