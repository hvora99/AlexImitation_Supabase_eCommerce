import { connection } from 'next/server';
import { redirect } from 'next/navigation';
import { createClient } from '@/utils/supabase/server';
import { ensureCustomerProfile } from '@/utils/profile';
import Link from 'next/link';
import LogoutButton from './LogoutButton';

export default async function AccountLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection();
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();

  if (error || !user) {
    redirect('/login');
  }

  await ensureCustomerProfile(supabase, user);

  const { count: unreadCount } = await supabase
    .from('customer_notifications')
    .select('id', { count: 'exact', head: true })
    .is('read_at', null);

  return (
    <div className="container section-padding">
      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '2rem' }} className="account-grid">
        <aside className="surface" style={{ padding: '2rem', height: 'max-content' }}>
          <h2 style={{ fontSize: '1.25rem', marginBottom: '1.5rem' }}>My Account</h2>
          <nav style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <Link href="/account" style={{ fontWeight: 500, color: 'var(--color-text)' }}>Dashboard</Link>
            <Link href="/account/orders" style={{ fontWeight: 500, color: 'var(--color-text)' }}>My Orders</Link>
            <Link href="/account/notifications" style={{ fontWeight: 500, color: 'var(--color-text)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              Notifications
              {unreadCount ? (
                <span style={{ backgroundColor: 'var(--color-primary)', color: 'white', fontSize: '0.75rem', padding: '0.125rem 0.375rem', borderRadius: '999px' }}>
                  {unreadCount}
                </span>
              ) : null}
            </Link>
            <Link href="/account/addresses" style={{ fontWeight: 500, color: 'var(--color-text)' }}>Saved Addresses</Link>
            <Link href="/account/profile" style={{ fontWeight: 500, color: 'var(--color-text)' }}>My Profile</Link>
            <hr style={{ borderTop: '1px solid var(--color-border)', margin: '0.5rem 0' }} />
            <LogoutButton />
          </nav>
        </aside>

        <main>
          {children}
        </main>
      </div>

      <style dangerouslySetInnerHTML={{__html: `
        @media (min-width: 768px) {
          .account-grid {
            grid-template-columns: 250px 1fr !important;
          }
        }
      `}} />
    </div>
  );
}

export const instant = false;
