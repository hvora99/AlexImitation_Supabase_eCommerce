'use client';
import React, { useEffect, useState } from 'react';
import { createClient } from '@/utils/supabase/client';
import Link from 'next/link';

export default function AdminNotificationBell() {
  const [counts, setCounts] = useState({ processing: 0, returns: 0, cancellations: 0 });
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    async function fetchCounts() {
      const supabase = createClient();

      const { count: processing } = await supabase
        .from('orders')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'processing');

      // Cancellation requested
      const { count: cancellations } = await supabase
        .from('orders')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'cancellation_requested');

      // Returns requested
      const { count: returns } = await supabase
        .from('orders')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'return_requested');

      setCounts({
        processing: processing || 0,
        cancellations: cancellations || 0,
        returns: returns || 0
      });
    }

    fetchCounts();
    const interval = setInterval(fetchCounts, 30000);
    return () => clearInterval(interval);
  }, []);

  const total = counts.processing + counts.cancellations + counts.returns;

  return (
    <div style={{ position: 'relative' }}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        style={{ position: 'relative', display: 'flex', alignItems: 'center', color: 'var(--color-text-main)' }}
        aria-label="Admin Notifications"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
          <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
        </svg>
        {total > 0 && (
          <span style={{
            position: 'absolute',
            top: '-6px',
            right: '-6px',
            backgroundColor: '#D9534F',
            color: 'white',
            fontSize: '0.65rem',
            fontWeight: 'bold',
            borderRadius: '10px',
            padding: '2px 5px',
            lineHeight: 1
          }}>
            {total}
          </span>
        )}
      </button>

      {isOpen && (
        <div style={{
          position: 'absolute',
          top: '100%',
          right: 0,
          marginTop: '0.5rem',
          width: '280px',
          backgroundColor: 'var(--color-surface)',
          border: '1px solid var(--color-border)',
          borderRadius: 'var(--border-radius)',
          boxShadow: 'var(--box-shadow-hover)',
          zIndex: 50,
          overflow: 'hidden'
        }}>
          <div style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)', backgroundColor: 'var(--color-bg-main)' }}>
            <h3 style={{ margin: 0, fontSize: '0.875rem', color: 'var(--color-primary-dark)' }}>Action Required</h3>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {total === 0 ? (
              <div style={{ padding: '1.5rem 1rem', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
                All clear! No pending actions.
              </div>
            ) : (
              <>
                {counts.processing > 0 && (
                  <Link href="/admin/orders?status=processing" style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', textDecoration: 'none', color: 'inherit' }}>
                    <span style={{ fontSize: '0.875rem' }}>Orders Awaiting Processing</span>
                    <span style={{ backgroundColor: 'var(--color-bg-cream)', padding: '2px 6px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 600 }}>{counts.processing}</span>
                  </Link>
                )}
                {counts.cancellations > 0 && (
                  <Link href="/admin/orders?status=cancellation_requested" style={{ padding: '1rem', borderBottom: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', textDecoration: 'none', color: 'inherit' }}>
                    <span style={{ fontSize: '0.875rem' }}>Pending Cancellations</span>
                    <span style={{ backgroundColor: '#FDECEA', color: '#D9534F', padding: '2px 6px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 600 }}>{counts.cancellations}</span>
                  </Link>
                )}
                {counts.returns > 0 && (
                  <Link href="/admin/orders?status=return_requested" style={{ padding: '1rem', display: 'flex', justifyContent: 'space-between', textDecoration: 'none', color: 'inherit' }}>
                    <span style={{ fontSize: '0.875rem' }}>Pending Returns</span>
                    <span style={{ backgroundColor: '#FDECEA', color: '#D9534F', padding: '2px 6px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 600 }}>{counts.returns}</span>
                  </Link>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}