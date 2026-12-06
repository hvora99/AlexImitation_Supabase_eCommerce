import { requireAdminUser } from '@/lib/admin';
import { createClient } from '@/utils/supabase/server';
import { connection } from 'next/server';
import Link from 'next/link';
import { formatCurrency } from '@/lib/format';

export const instant = false;

export const metadata = {
  title: 'Admin Dashboard | Alex Imitation',
};

export default async function AdminDashboardPage() {
  await connection();
  await requireAdminUser();
  const supabase = await createClient();

  // Fetch counts
  const { count: productsCount } = await supabase.from('products').select('*', { count: 'exact', head: true });
  const { count: variantsCount } = await supabase.from('product_variants').select('*', { count: 'exact', head: true });

  const { data: orderStats } = await supabase.from('orders').select('status, payment_status, amount_paise');

  let totalOrders = 0;
  let processing = 0;
  let packed = 0;
  let shipped = 0;
  let cancellations = 0;
  let returns = 0;
  let refunds = 0;
  let verifiedPaymentPaise = 0;

  orderStats?.forEach(o => {
    totalOrders++;
    if (o.status === 'processing') processing++;
    if (o.status === 'packed') packed++;
    if (o.status === 'shipped') shipped++;
    if (o.status === 'cancellation_requested') cancellations++;
    if (o.status === 'return_requested') returns++;
    if (o.payment_status === 'refund_pending') refunds++;
    if (o.payment_status === 'captured' || o.payment_status === 'settled') {
      verifiedPaymentPaise += (o.amount_paise || 0);
    }
  });

  // Active low stock variants (threshold 1 to 5)
  const { data: lowStock, error: lowStockErr } = await supabase
    .from('product_variants')
    .select('id, sku, stock_quantity, products!inner(name, is_active)')
    .eq('is_active', true)
    .eq('products.is_active', true)
    .gt('stock_quantity', 0)
    .lte('stock_quantity', 5)
    .order('stock_quantity', { ascending: true })
    .limit(10);

  // Active zero stock variants
  const { data: zeroStock, error: zeroStockErr } = await supabase
    .from('product_variants')
    .select('id, sku, stock_quantity, products!inner(name, is_active)')
    .eq('is_active', true)
    .eq('products.is_active', true)
    .lte('stock_quantity', 0)
    .order('stock_quantity', { ascending: true })
    .limit(10);

  if (lowStockErr) console.error("Low stock query error:", lowStockErr);
  if (zeroStockErr) console.error("Zero stock query error:", zeroStockErr);

  // Recent orders
  const { data: recentOrders } = await supabase
    .from('orders')
    .select('id, created_at, status, amount_paise, payment_status, profiles(full_name)')
    .order('created_at', { ascending: false })
    .limit(5);

  // For the chart, we need to group verified payments by date (last 7 days)
  const last7Days = [...Array(7)].map((_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    return d.toISOString().split('T')[0];
  });

  const dailyRevenue: Record<string, number> = {};
  last7Days.forEach(d => dailyRevenue[d] = 0);

  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const { data: recentPayments } = await supabase
    .from('orders')
    .select('created_at, amount_paise')
    .in('payment_status', ['captured', 'settled'])
    .gte('created_at', sevenDaysAgo.toISOString());

  recentPayments?.forEach(p => {
    const date = p.created_at.split('T')[0];
    if (dailyRevenue[date] !== undefined) {
      dailyRevenue[date] += (p.amount_paise || 0);
    }
  });

  const chartData = last7Days.map(date => ({
    date: date.substring(5),
    amount: dailyRevenue[date] / 100 // Convert paise to INR for chart
  }));
  const hasAnyPayment = chartData.some(d => d.amount > 0);
  const maxRevenue = hasAnyPayment ? Math.max(...chartData.map(d => d.amount)) : 1; // minimum 1 to avoid division by zero

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h1 className="section-title" style={{ margin: 0 }}>Business Overview</h1>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1.5rem' }}>
        <div className="surface" style={{ padding: '1.5rem', borderLeft: '4px solid var(--color-primary)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--color-text-muted)' }}>
            <span style={{ fontSize: '0.875rem' }}>Verified Captured Payments</span>
          </div>
          <div style={{ fontSize: '2rem', fontWeight: 700, color: 'var(--color-primary-dark)', margin: '0.5rem 0' }}>
            {formatCurrency(verifiedPaymentPaise)}
          </div>
        </div>

        <div className="surface" style={{ padding: '1.5rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--color-text-muted)' }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg>
            <span style={{ fontSize: '0.875rem' }}>Total Orders</span>
          </div>
          <div style={{ fontSize: '2rem', fontWeight: 700, color: 'var(--color-text-main)', margin: '0.5rem 0' }}>{totalOrders}</div>
        </div>

        <div className="surface" style={{ padding: '1.5rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--color-text-muted)' }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path></svg>
            <span style={{ fontSize: '0.875rem' }}>Catalog</span>
          </div>
          <div style={{ fontSize: '1.25rem', fontWeight: 600, color: 'var(--color-text-main)', margin: '0.5rem 0' }}>{productsCount} Products</div>
          <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>{variantsCount} Variants</div>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
        <Link href="/admin/products" className="btn btn-primary" style={{ fontSize: '0.875rem' }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: '0.5rem' }}><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
          Add Product
        </Link>
        <Link href="/admin/categories" className="btn btn-secondary" style={{ fontSize: '0.875rem' }}>
          Add Category
        </Link>
        <Link href="/admin/products" className="btn btn-secondary" style={{ fontSize: '0.875rem' }}>
          Manage Stock
        </Link>
        <Link href="/admin/orders" className="btn btn-secondary" style={{ fontSize: '0.875rem' }}>
          View Orders
        </Link>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1rem' }}>
        <Link href="/admin/orders?status=processing" style={{ textDecoration: 'none' }}>
          <div className="surface" style={{ padding: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Awaiting Processing</span>
            <span style={{ fontWeight: 600, color: processing > 0 ? 'var(--color-accent-gold)' : 'inherit' }}>{processing}</span>
          </div>
        </Link>
        <Link href="/admin/orders?status=processing_packed" style={{ textDecoration: 'none' }}>
          <div className="surface" style={{ padding: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Packed / Awaiting Dispatch</span>
            <span style={{ fontWeight: 600 }}>{packed}</span>
          </div>
        </Link>
        <Link href="/admin/orders?status=shipped_delivered" style={{ textDecoration: 'none' }}>
          <div className="surface" style={{ padding: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Shipped Orders</span>
            <span style={{ fontWeight: 600 }}>{shipped}</span>
          </div>
        </Link>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
        <Link href="/admin/orders?status=cancellation_requested" style={{ textDecoration: 'none' }}>
          <div className="surface" style={{ padding: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Pending Cancellations</span>
            <span style={{ fontWeight: 600, color: cancellations > 0 ? '#D9534F' : 'inherit' }}>{cancellations}</span>
          </div>
        </Link>
        <Link href="/admin/orders?status=return_requested" style={{ textDecoration: 'none' }}>
          <div className="surface" style={{ padding: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Pending Returns</span>
            <span style={{ fontWeight: 600, color: returns > 0 ? '#D9534F' : 'inherit' }}>{returns}</span>
          </div>
        </Link>
        <div className="surface" style={{ padding: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Pending Refunds</span>
          <span style={{ fontWeight: 600, color: refunds > 0 ? '#D9534F' : 'inherit' }}>{refunds}</span>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '2rem', flexWrap: 'wrap' }}>

        {/* Chart */}
        <div className="surface" style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', flex: '1 1 60%', minWidth: '300px' }}>
          <h2 style={{ fontSize: '1.125rem', margin: '0 0 1.5rem 0' }}>Verified Captured Payments (Last 7 Days)</h2>
          {hasAnyPayment ? (
            <div style={{ flex: 1, display: 'flex', alignItems: 'flex-end', gap: '0.5rem', height: '200px', paddingTop: '1rem' }}>
              {chartData.map((d, i) => {
                const heightPct = (d.amount / maxRevenue) * 100;
                return (
                  <div key={i} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', gap: '0.5rem', height: '100%' }}>
                    <div style={{ width: '100%', position: 'relative', height: '100%', borderRadius: '4px 4px 0 0', display: 'flex', alignItems: 'flex-end' }}>
                      <div style={{
                        width: '100%',
                        height: `${heightPct}%`,
                        backgroundColor: 'var(--color-accent-gold)',
                        borderRadius: '4px 4px 0 0',
                        transition: 'height 0.3s'
                      }} title={`₹${d.amount.toFixed(2)}`} />
                    </div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{d.date}</span>
                  </div>
                );
              })}
            </div>
          ) : (
             <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
               No payment activity in this period.
             </div>
          )}
          {maxRevenue === 1000 && dailyRevenue[last7Days[last7Days.length - 1]] === 0 && (
             <div style={{ textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '0.875rem', marginTop: '1rem' }}>No payment activity in this period.</div>
          )}
        </div>

        {/* Low Stock */}
        <div className="surface" style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', flex: '1 1 35%', minWidth: '300px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
            <h2 style={{ fontSize: '1.125rem', margin: 0 }}>Stock Alerts</h2>
            <Link href="/admin/products" style={{ fontSize: '0.875rem', color: 'var(--color-primary)' }}>Manage &rarr;</Link>
          </div>
          {(!lowStock || lowStock.length === 0) && (!zeroStock || zeroStock.length === 0) ? (
            <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>Inventory is healthy. No low-stock variants.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
              {zeroStock && zeroStock.length > 0 && (
                <div>
                  <h3 style={{ fontSize: '0.875rem', color: '#D9534F', marginBottom: '0.5rem' }}>Out of Stock (Zero)</h3>
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}>
                        <th style={{ paddingBottom: '0.5rem' }}>Product & SKU</th>
                        <th style={{ paddingBottom: '0.5rem', textAlign: 'right' }}>Stock</th>
                      </tr>
                    </thead>
                    <tbody>
                      {zeroStock.map(variant => (
                        <tr key={variant.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                          <td style={{ padding: '0.75rem 0' }}>
                            <div style={{ fontWeight: 500 }}>{(variant.products as unknown as Record<string, string>)?.name || (variant.products as unknown as Record<string, string>[])?.[0]?.name}</div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{variant.sku}</div>
                          </td>
                          <td style={{ padding: '0.75rem 0', textAlign: 'right' }}>
                            <span style={{ backgroundColor: '#FDECEA', color: '#D9534F', padding: '0.25rem 0.5rem', borderRadius: '4px', fontWeight: 600 }}>
                              {variant.stock_quantity}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {lowStock && lowStock.length > 0 && (
                <div>
                  <h3 style={{ fontSize: '0.875rem', color: '#92400E', marginBottom: '0.5rem' }}>Low Stock (1-5 units)</h3>
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}>
                        <th style={{ paddingBottom: '0.5rem' }}>Product & SKU</th>
                        <th style={{ paddingBottom: '0.5rem', textAlign: 'right' }}>Stock</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lowStock.map(variant => (
                        <tr key={variant.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                          <td style={{ padding: '0.75rem 0' }}>
                            <div style={{ fontWeight: 500 }}>{(variant.products as unknown as Record<string, string>)?.name || (variant.products as unknown as Record<string, string>[])?.[0]?.name}</div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{variant.sku}</div>
                          </td>
                          <td style={{ padding: '0.75rem 0', textAlign: 'right' }}>
                            <span style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '0.25rem 0.5rem', borderRadius: '4px', fontWeight: 600 }}>
                              {variant.stock_quantity}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Recent Orders */}
      <div className="surface" style={{ padding: '1.5rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
          <h2 style={{ fontSize: '1.125rem', margin: 0 }}>Recent Orders</h2>
          <Link href="/admin/orders" style={{ fontSize: '0.875rem', color: 'var(--color-primary)' }}>View All &rarr;</Link>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}>
                <th style={{ padding: '0.75rem 0' }}>ID</th>
                <th style={{ padding: '0.75rem 0' }}>Date</th>
                <th style={{ padding: '0.75rem 0' }}>Customer</th>
                <th style={{ padding: '0.75rem 0' }}>Status</th>
                <th style={{ padding: '0.75rem 0' }}>Payment</th>
                <th style={{ padding: '0.75rem 0' }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {(!recentOrders || recentOrders.length === 0) ? (
                <tr><td colSpan={6} style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>No orders yet.</td></tr>
              ) : (
                recentOrders.map(order => (
                  <tr key={order.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                    <td style={{ padding: '0.75rem 0' }}>
                      <Link href={`/admin/orders/${order.id}`} style={{ color: 'var(--color-primary)', fontWeight: 500 }}>
                        {order.id.split('-')[0]}
                      </Link>
                    </td>
                    <td style={{ padding: '0.75rem 0' }}>{new Date(order.created_at).toLocaleDateString()}</td>
                    <td style={{ padding: '0.75rem 0' }}>{((order.profiles as unknown as Record<string, string>)?.full_name) || ((order.profiles as unknown as Record<string, string>[])?.[0]?.full_name) || 'Unknown'}</td>
                    <td style={{ padding: '0.75rem 0' }}>
                      <span style={{ backgroundColor: 'var(--color-bg-cream)', padding: '0.25rem 0.5rem', borderRadius: '4px', textTransform: 'capitalize' }}>
                        {order.status}
                      </span>
                    </td>
                    <td style={{ padding: '0.75rem 0' }}>
                      <span style={{
                        backgroundColor: order.payment_status === 'captured' ? '#D1FAE5' : '#F3F4F6',
                        color: order.payment_status === 'captured' ? '#065F46' : 'inherit',
                        padding: '0.25rem 0.5rem',
                        borderRadius: '4px'
                      }}>
                        {order.payment_status}
                      </span>
                    </td>
                    <td style={{ padding: '0.75rem 0', fontWeight: 500 }}>{formatCurrency(order.amount_paise || 0)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

    </div>
  );
}
