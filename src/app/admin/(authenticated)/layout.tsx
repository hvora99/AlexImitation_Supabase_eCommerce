import React from 'react';
import { requireAdminUser } from '@/lib/admin';
import AdminSidebar from '../components/AdminSidebar';
import AdminHeader from '../components/AdminHeader';

export default async function AuthenticatedAdminLayout({ children }: { children: React.ReactNode }) {
  // This securely enforces that only admins can access these pages
  const user = await requireAdminUser();

  return (
    <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', backgroundColor: 'var(--color-bg-main)' }}>
      <AdminSidebar />
      <div className="admin-main" style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden' }}>
        <AdminHeader email={user.email || 'Admin'} />
        <main className="admin-content" style={{ flex: 1, padding: '2rem', overflowY: 'auto' }}>
          {children}
        </main>
      </div>
    </div>
  );
}