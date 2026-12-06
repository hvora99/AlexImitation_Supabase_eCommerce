import { requireAdminUser } from '@/lib/admin';
import { createClient } from '@/utils/supabase/server';
import Link from 'next/link';
import { formatCurrency } from '@/lib/format';
import { connection } from 'next/server';

export const metadata = {
  title: 'Manage Orders | Admin',
};

export default async function AdminOrdersPage({
  searchParams
}: {
  searchParams: Promise<{ page?: string, query?: string, status?: string }> | { page?: string, query?: string, status?: string }
}) {
  await connection();
  const resolvedParams = await searchParams;
  await requireAdminUser();
  const supabase = await createClient();

  const page = parseInt(resolvedParams.page || '1', 10);
  const limit = 20;
  const from = (page - 1) * limit;
  const to = from + limit - 1;
  const query = resolvedParams.query || '';
  const statusFilter = resolvedParams.status || '';

  // To count stats
  const { data: stats } = await supabase.from('orders').select('status, payment_status, reconciliation_status');

  let totalOrders = 0;
  let pendingPayment = 0;
  let confirmed = 0;
  let processingPacked = 0;
  let shippedDelivered = 0;
  let reconciliationRequired = 0;

  stats?.forEach(o => {
    totalOrders++;
    if (o.status === 'pending' || o.status === 'payment_review') pendingPayment++;
    if (o.status === 'confirmed') confirmed++;
    if (o.status === 'processing' || o.status === 'packed') processingPacked++;
    if (o.status === 'shipped' || o.status === 'delivered') shippedDelivered++;
    if (o.reconciliation_status === 'required') reconciliationRequired++;
  });

  let dbQuery = supabase
    .from('orders')
    .select('*, profiles(full_name, email)', { count: 'exact' });

  if (statusFilter) {
      if (statusFilter === 'processing_packed') {
          dbQuery = dbQuery.in('status', ['processing', 'packed']);
      } else if (statusFilter === 'shipped_delivered') {
          dbQuery = dbQuery.in('status', ['shipped', 'delivered']);
      } else if (statusFilter === 'cancelled_expired') {
          dbQuery = dbQuery.in('status', ['cancelled', 'expired']);
      } else if (statusFilter === 'reconciliation_required') {
          dbQuery = dbQuery.eq('reconciliation_status', 'required');
      } else if (statusFilter === 'cancellation_requested') {
          const { data: cReqs } = await supabase.from('cancellation_requests').select('order_id').eq('status', 'pending');
          const cOrderIds = cReqs?.map(r => r.order_id) || [];
          dbQuery = dbQuery.in('id', cOrderIds.length > 0 ? cOrderIds : ['00000000-0000-0000-0000-000000000000']);
      } else if (statusFilter === 'return_requested') {
          const { data: rReqs } = await supabase.from('return_requests').select('order_id').in('status', ['pending', 'approved']);
          const rOrderIds = rReqs?.map(r => r.order_id) || [];
          dbQuery = dbQuery.in('id', rOrderIds.length > 0 ? rOrderIds : ['00000000-0000-0000-0000-000000000000']);
      } else if (statusFilter === 'pending') {
          dbQuery = dbQuery.in('status', ['pending', 'payment_review']);
      } else {
          dbQuery = dbQuery.eq('status', statusFilter);
      }
  }

  if (query) {
      // Very basic UUID search vs email
      if (query.includes('-')) {
          dbQuery = dbQuery.eq('id', query);
      } else {
          // Can't search nested table easily without a view, so we will do a filter on returned results or a broader text search if we had one.
          // Since we can't search profiles.email directly here, we will just fetch and limit search to order ID for this phase.
          dbQuery = dbQuery.ilike('id::text', `%${query}%`);
      }
  }

  const { data: orders, count } = await dbQuery
    .order('created_at', { ascending: false })
    .range(from, to);

  const totalPages = Math.ceil((count || 0) / limit);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem' }}>
        <div>
          <Link href="/admin" style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', textDecoration: 'none', marginBottom: '0.5rem', display: 'inline-block' }}>&larr; Back to Dashboard</Link>
          <h1 className="section-title" style={{ margin: 0 }}>Orders</h1>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '1rem', marginBottom: '2rem' }}>
        <div className="surface" style={{ padding: '1rem', borderRadius: '8px' }}>
          <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Total</div>
          <div style={{ fontSize: '1.5rem', fontWeight: 600 }}>{totalOrders}</div>
        </div>
        <div className="surface" style={{ padding: '1rem', borderRadius: '8px' }}>
          <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Pending Pay</div>
          <div style={{ fontSize: '1.5rem', fontWeight: 600 }}>{pendingPayment}</div>
        </div>
        <div className="surface" style={{ padding: '1rem', borderRadius: '8px' }}>
          <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Confirmed</div>
          <div style={{ fontSize: '1.5rem', fontWeight: 600 }}>{confirmed}</div>
        </div>
        <div className="surface" style={{ padding: '1rem', borderRadius: '8px' }}>
          <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Processing/Packed</div>
          <div style={{ fontSize: '1.5rem', fontWeight: 600 }}>{processingPacked}</div>
        </div>
        <div className="surface" style={{ padding: '1rem', borderRadius: '8px' }}>
          <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Shipped/Deliv.</div>
          <div style={{ fontSize: '1.5rem', fontWeight: 600 }}>{shippedDelivered}</div>
        </div>
        <div className="surface" style={{ padding: '1rem', borderRadius: '8px' }}>
          <div style={{ fontSize: '0.875rem', color: '#92400E' }}>Reconciliation</div>
          <div style={{ fontSize: '1.5rem', fontWeight: 600, color: '#92400E' }}>{reconciliationRequired}</div>
        </div>
      </div>

      <div className="surface" style={{ padding: '1.5rem', marginBottom: '2rem' }}>
        <form style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
          <input type="text" name="query" defaultValue={query} placeholder="Search Order ID..." style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px', flex: 1, minWidth: '200px' }} />
          <select name="status" defaultValue={statusFilter} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }}>
            <option value="">All Statuses</option>
            <option value="pending">Pending Payment</option>
            <option value="confirmed">Confirmed</option>
            <option value="processing_packed">Processing & Packed</option>
            <option value="shipped_delivered">Shipped & Delivered</option>
            <option value="cancelled_expired">Cancelled / Expired</option>
            <option value="reconciliation_required">Needs Reconciliation</option>
            <option value="cancellation_requested">Cancellation Requested</option>
            <option value="return_requested">Return Requested / Approved</option>
          </select>
          <button type="submit" className="btn btn-secondary">Filter</button>
        </form>
      </div>

      <div className="surface" style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid var(--color-border)' }}>
              <th style={{ padding: '1rem' }}>Order ID</th>
              <th style={{ padding: '1rem' }}>Date</th>
              <th style={{ padding: '1rem' }}>Customer</th>
              <th style={{ padding: '1rem' }}>Total</th>
              <th style={{ padding: '1rem' }}>Payment</th>
              <th style={{ padding: '1rem' }}>Fulfillment</th>
              <th style={{ padding: '1rem' }}>Action</th>
            </tr>
          </thead>
          <tbody>
            {(!orders || orders.length === 0) ? (
              <tr>
                <td colSpan={7} style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                  No orders found.
                </td>
              </tr>
            ) : (
              orders.map(order => (
                <tr key={order.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                  <td style={{ padding: '1rem', fontWeight: 500 }}>{order.id.split('-')[0]}</td>
                  <td style={{ padding: '1rem', fontSize: '0.875rem' }}>{new Date(order.created_at).toLocaleDateString()}</td>
                  <td style={{ padding: '1rem' }}>
                    <div style={{ fontWeight: 500 }}>{(order.profiles as Record<string, unknown>)?.full_name as string || 'Unknown'}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{(order.profiles as Record<string, unknown>)?.email as string}</div>
                  </td>
                  <td style={{ padding: '1rem', fontWeight: 500 }}>{formatCurrency(order.amount_paise || order.total_amount || 0)}</td>
                  <td style={{ padding: '1rem' }}>
                    {order.reconciliation_status === 'required' ? (
                        <span style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '0.25rem 0.5rem', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 500 }}>Reconcile</span>
                    ) : (
                        <span style={{ backgroundColor: order.payment_status === 'captured' ? '#D1FAE5' : '#F3F4F6', color: order.payment_status === 'captured' ? '#065F46' : 'inherit', padding: '0.25rem 0.5rem', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 500 }}>{order.payment_status}</span>
                    )}
                  </td>
                  <td style={{ padding: '1rem' }}>
                    <span style={{ backgroundColor: '#F3F4F6', padding: '0.25rem 0.5rem', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 500, textTransform: 'capitalize' }}>
                      {order.status}
                    </span>
                  </td>
                  <td style={{ padding: '1rem' }}>
                    <Link href={`/admin/orders/${order.id}`} style={{ color: 'var(--color-primary-dark)', fontWeight: 500, fontSize: '0.875rem' }}>View</Link>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', gap: '1rem', marginTop: '2rem' }}>
          {page > 1 && (
            <Link href={`/admin/orders?page=${page - 1}&query=${query}&status=${statusFilter}`} className="btn btn-secondary">Previous</Link>
          )}
          <span style={{ display: 'flex', alignItems: 'center', color: 'var(--color-text-muted)' }}>
            Page {page} of {totalPages}
          </span>
          {page < totalPages && (
            <Link href={`/admin/orders?page=${page + 1}&query=${query}&status=${statusFilter}`} className="btn btn-secondary">Next</Link>
          )}
        </div>
      )}
    </div>
  );
}

export const instant = false;
