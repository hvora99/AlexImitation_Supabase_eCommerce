import { connection } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import Link from 'next/link';
import { formatCurrency } from '@/lib/format';

const ShoppingBagIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
);

const PackageIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="16.5" y1="9.4" x2="7.5" y2="4.21"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>
);

const MapPinIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
);

const BellIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
);

export const metadata = {
  title: 'My Account | Alex Imitation',
};

export default async function AccountDashboard() {
  await connection();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return null;

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();

  const { data: recentOrders } = await supabase
    .from('orders')
    .select('*')
    .eq('profile_id', user.id)
    .order('created_at', { ascending: false })
    .limit(3);

  const { count: totalOrdersCount } = await supabase
    .from('orders')
    .select('id', { count: 'exact', head: true })
    .eq('profile_id', user.id);

  const { count: activeOrdersCount } = await supabase
    .from('orders')
    .select('id', { count: 'exact', head: true })
    .eq('profile_id', user.id)
    .in('status', ['pending', 'processing', 'shipped']);

  const { count: addressesCount } = await supabase
    .from('addresses')
    .select('id', { count: 'exact', head: true })
    .eq('profile_id', user.id);

  const { count: unreadCount } = await supabase
    .from('customer_notifications')
    .select('id', { count: 'exact', head: true })
    .eq('customer_id', user.id)
    .is('read_at', null);

  return (
    <div className="surface" style={{ padding: '2rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem' }}>
        <div>
          <h1 className="section-title" style={{ fontSize: '1.75rem', marginBottom: '0.25rem' }}>
            Welcome, {profile?.full_name || 'Customer'}
          </h1>
          <p style={{ color: 'var(--color-text-muted)' }}>
            Manage your account settings and track your orders.
          </p>
        </div>
        <Link href="/products" className="btn btn-secondary">
          Continue Shopping
        </Link>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', marginBottom: '2.5rem' }}>
        <div style={{ backgroundColor: 'var(--color-bg-off-white)', padding: '1.5rem', borderRadius: 'var(--border-radius)', border: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={{ backgroundColor: '#F3E8C1', color: 'var(--color-primary-dark)', width: '48px', height: '48px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <ShoppingBagIcon />
          </div>
          <div>
            <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Total Orders</p>
            <p style={{ margin: 0, fontSize: '1.5rem', fontWeight: 600 }}>{totalOrdersCount || 0}</p>
          </div>
        </div>

        <div style={{ backgroundColor: 'var(--color-bg-off-white)', padding: '1.5rem', borderRadius: 'var(--border-radius)', border: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={{ backgroundColor: '#F3E8C1', color: 'var(--color-primary-dark)', width: '48px', height: '48px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <PackageIcon />
          </div>
          <div>
            <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Active Orders</p>
            <p style={{ margin: 0, fontSize: '1.5rem', fontWeight: 600 }}>{activeOrdersCount || 0}</p>
          </div>
        </div>

        <div style={{ backgroundColor: 'var(--color-bg-off-white)', padding: '1.5rem', borderRadius: 'var(--border-radius)', border: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={{ backgroundColor: '#F3E8C1', color: 'var(--color-primary-dark)', width: '48px', height: '48px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <MapPinIcon />
          </div>
          <div>
            <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Saved Addresses</p>
            <p style={{ margin: 0, fontSize: '1.5rem', fontWeight: 600 }}>{addressesCount || 0}</p>
          </div>
        </div>

        <div style={{ backgroundColor: 'var(--color-bg-off-white)', padding: '1.5rem', borderRadius: 'var(--border-radius)', border: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={{ backgroundColor: '#F3E8C1', color: 'var(--color-primary-dark)', width: '48px', height: '48px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <BellIcon />
          </div>
          <div>
            <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Notifications</p>
            <p style={{ margin: 0, fontSize: '1.5rem', fontWeight: 600 }}>{unreadCount || 0}</p>
          </div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '2rem' }}>
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>
            <h2 style={{ fontSize: '1.25rem', margin: 0 }}>Recent Orders</h2>
            <Link href="/account/orders" style={{ color: 'var(--color-primary-dark)', fontWeight: 500, fontSize: '0.875rem' }}>View All</Link>
          </div>
          {recentOrders && recentOrders.length > 0 ? (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {recentOrders.map(order => (
                <li key={order.id} style={{ padding: '1rem 0', borderBottom: '1px solid var(--color-border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                    <span style={{ fontWeight: 500 }}>Order #{order.id.split('-')[0]}</span>
                    <span style={{ fontWeight: 600 }}>{formatCurrency(order.amount_paise || 0)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
                    <span>{new Date(order.created_at).toLocaleDateString()}</span>
                    <span style={{ textTransform: 'capitalize' }}>{order.status}</span>
                  </div>
                  <div style={{ marginTop: '0.75rem' }}>
                    <Link href={`/account/orders/${order.id}`} className="btn btn-secondary" style={{ padding: '0.25rem 0.75rem', fontSize: '0.875rem' }}>View Details</Link>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div style={{ textAlign: 'center', padding: '2rem', backgroundColor: 'var(--color-bg-off-white)', borderRadius: 'var(--border-radius)', border: '1px dashed var(--color-border)' }}>
              <p style={{ color: 'var(--color-text-muted)', marginBottom: '1rem' }}>You haven&apos;t placed any orders yet.</p>
              <Link href="/products" className="btn btn-primary">Start Shopping</Link>
            </div>
          )}
        </div>

        <div>
          <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Account Details</h2>
          <div style={{ backgroundColor: 'var(--color-bg-off-white)', padding: '1.5rem', borderRadius: 'var(--border-radius)', border: '1px solid var(--color-border)' }}>
            <div style={{ marginBottom: '1.5rem' }}>
              <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', margin: '0 0 0.25rem 0' }}>Full Name</p>
              <p style={{ fontWeight: 500, margin: 0 }}>{profile?.full_name}</p>
            </div>
            <div style={{ marginBottom: '1.5rem' }}>
              <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', margin: '0 0 0.25rem 0' }}>Email Address</p>
              <p style={{ fontWeight: 500, margin: 0 }}>{user.email}</p>
            </div>
            <Link href="/account/profile" className="btn btn-secondary">Edit Profile</Link>
          </div>
        </div>
      </div>
    </div>
  );
}

export const instant = false;
