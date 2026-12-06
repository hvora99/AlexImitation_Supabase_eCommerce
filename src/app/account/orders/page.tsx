import { connection } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import Link from 'next/link';
import { formatCurrency } from '@/lib/format';

export const metadata = {
  title: 'My Orders | Alex Imitation',
};

export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }> | { page?: string };
}) {
  const resolvedParams = await searchParams;
  await connection();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return null;

  const page = parseInt(resolvedParams.page || '1', 10);
  const limit = 10;
  const from = (page - 1) * limit;
  const to = from + limit - 1;

  const { data: orders, count } = await supabase
    .from('orders')
    .select('id, created_at, amount_paise, status', { count: 'exact' })
    .eq('profile_id', user.id)
    .order('created_at', { ascending: false })
    .range(from, to);

  const totalPages = Math.ceil((count || 0) / limit);

  return (
    <div className="surface" style={{ padding: '2rem' }}>
      <h1 className="section-title" style={{ fontSize: '1.75rem', marginBottom: '1.5rem' }}>My Orders</h1>

      {!orders || orders.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '3rem 0', color: 'var(--color-text-muted)' }}>
          <p style={{ marginBottom: '1rem' }}>You haven&apos;t placed any orders yet.</p>
          <Link href="/products" className="btn btn-primary">Start Shopping</Link>
        </div>
      ) : (
        <>
          <div style={{ display: 'grid', gap: '1rem' }}>
            {orders.map(order => (
              <div key={order.id} style={{ border: '1px solid var(--color-border)', borderRadius: '8px', padding: '1.5rem', display: 'flex', flexWrap: 'wrap', gap: '1.5rem', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 600, marginBottom: '0.25rem' }}>Order #{order.id.split('-')[0]}</div>
                  <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>{new Date(order.created_at).toLocaleDateString()}</div>
                </div>
                <div>
                  <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', marginBottom: '0.25rem' }}>Total</div>
                  <div style={{ fontWeight: 600 }}>{formatCurrency(order.amount_paise || 0)}</div>
                </div>
                <div>
                  <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', marginBottom: '0.25rem' }}>Status</div>
                  <div style={{ display: 'inline-block', padding: '0.25rem 0.5rem', backgroundColor: '#F3F4F6', borderRadius: '4px', fontSize: '0.875rem', fontWeight: 500 }}>
                    {order.status}
                  </div>
                </div>
                <div>
                  <Link href={`/account/orders/${order.id}`} className="btn btn-secondary" style={{ padding: '0.5rem 1rem' }}>
                    View Details
                  </Link>
                </div>
              </div>
            ))}
          </div>

          {totalPages > 1 && (
            <div style={{ display: 'flex', justifyContent: 'center', gap: '1rem', marginTop: '2rem' }}>
              {page > 1 && (
                <Link href={`/account/orders?page=${page - 1}`} className="btn btn-secondary">Previous</Link>
              )}
              <span style={{ display: 'flex', alignItems: 'center', color: 'var(--color-text-muted)' }}>
                Page {page} of {totalPages}
              </span>
              {page < totalPages && (
                <Link href={`/account/orders?page=${page + 1}`} className="btn btn-secondary">Next</Link>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export const instant = false;
