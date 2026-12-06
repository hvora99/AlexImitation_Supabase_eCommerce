import React from 'react';

export default function InfoLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="container section-padding">
      <div className="surface" style={{ padding: '3rem 2rem', maxWidth: '800px', margin: '0 auto', borderRadius: 'var(--border-radius)' }}>
        {children}
      </div>
    </div>
  );
}
