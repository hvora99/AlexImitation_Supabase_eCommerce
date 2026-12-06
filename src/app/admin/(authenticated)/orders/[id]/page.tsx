import { requireAdminUser } from '@/lib/admin';
import { createClient } from '@/utils/supabase/server';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { formatCurrency } from '@/lib/format';
import OrderStatusControls from './OrderStatusControls';
import ShipmentControls from './ShipmentControls';
import AdminRequestControls from './AdminRequestControls';
import { connection } from 'next/server';

export const metadata = {
  title: 'Order Details | Admin',
};

export default async function AdminOrderDetailsPage({ params }: { params: Promise<{ id: string }> | { id: string } }) {
  await connection();
  const resolvedParams = await params;
  await requireAdminUser();
  const supabase = await createClient();

  const { data: order, error } = await supabase
    .from('orders')
    .select('*, profiles(full_name, email)')
    .eq('id', resolvedParams.id)
    .single();

  if (error || !order) {
    notFound();
  }

  const { data: items } = await supabase
    .from('order_items')
    .select('*')
    .eq('order_id', order.id);

  const { data: history } = await supabase
    .from('order_status_history')
    .select('*, auth_users:admin_id(email)')
    .eq('order_id', order.id)
    .order('created_at', { ascending: false });

  const { data: shipment } = await supabase
    .from('order_shipments')
    .select('id, order_id, courier_company, tracking_number, tracking_url, estimated_delivery_date, status, shipped_at, delivered_at, created_at, updated_at')
    .eq('order_id', order.id)
    .single();

  const { data: cancellationReqs } = await supabase
    .from('cancellation_requests')
    .select('*')
    .eq('order_id', order.id)
    .order('created_at', { ascending: false });
  const cancellationReq = cancellationReqs?.[0];

  const { data: returnReqs } = await supabase
    .from('return_requests')
    .select('*')
    .eq('order_id', order.id)
    .order('created_at', { ascending: false });
  const returnReq = returnReqs?.[0];

  const { data: refunds } = await supabase
    .from('refunds')
    .select('*')
    .eq('order_id', order.id);
  const refund = refunds?.[0];

  const shippingAddr = order.shipping_address_snapshot as Record<string, string> | null;

  return (
    <div>
      <div style={{ marginBottom: '2rem' }}>
        <Link href="/admin/orders" style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', textDecoration: 'none', marginBottom: '0.5rem', display: 'inline-block' }}>&larr; Back to Orders</Link>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
          <div>
            <h1 className="section-title" style={{ margin: '0 0 0.5rem 0' }}>Order #{order.id.split('-')[0]}</h1>
            <p style={{ color: 'var(--color-text-muted)' }}>Placed on {new Date(order.created_at).toLocaleString()}</p>
          </div>
          <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
            {order.reconciliation_status === 'required' ? (
                <span style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '0.25rem 0.5rem', borderRadius: '4px', fontSize: '0.875rem', fontWeight: 500 }}>Requires Reconciliation</span>
            ) : (
                <span style={{ backgroundColor: order.payment_status === 'captured' ? '#D1FAE5' : '#F3F4F6', color: order.payment_status === 'captured' ? '#065F46' : 'inherit', padding: '0.25rem 0.5rem', borderRadius: '4px', fontSize: '0.875rem', fontWeight: 500 }}>Payment: {order.payment_status}</span>
            )}
            <span style={{ backgroundColor: '#F3F4F6', padding: '0.25rem 0.5rem', borderRadius: '4px', fontSize: '0.875rem', fontWeight: 500, textTransform: 'capitalize' }}>
              Status: {order.status}
            </span>
          </div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '2rem', marginBottom: '2rem' }}>
        <AdminRequestControls cancellationReq={cancellationReq} returnReq={returnReq} refund={refund} />
        <OrderStatusControls order={order} />
        <ShipmentControls order={order} shipment={shipment} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '2rem', marginBottom: '2rem' }}>
        <div className="surface" style={{ padding: '2rem' }}>
          <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Items</h2>
          {(!items || items.length === 0) ? (
            <p style={{ color: 'var(--color-text-muted)' }}>No items found.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {items.map(item => {
                const attrs = item.variant_attributes_snapshot ? Object.entries(item.variant_attributes_snapshot as Record<string, string>).map(([k, v]) => `${k}: ${v}`).join(', ') : '';
                return (
                  <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: '1rem', borderBottom: '1px dashed var(--color-border)' }}>
                    <div>
                      <div style={{ fontWeight: 500 }}>{item.product_name_snapshot || 'Unknown Product'}</div>
                      <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem', margin: '0.25rem 0' }}>
                        SKU: {item.variant_sku_snapshot || item.product_sku_snapshot || 'N/A'} {attrs && ` | ${attrs}`}
                      </div>
                      <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
                        Qty: {item.quantity} x {formatCurrency(item.purchase_price || 0)}
                      </div>
                    </div>
                    <div style={{ fontWeight: 600 }}>
                      {formatCurrency(item.line_total || (item.quantity * (item.purchase_price || 0)))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ marginTop: '1.5rem', display: 'flex', flexDirection: 'column', gap: '0.5rem', alignItems: 'flex-end', fontSize: '0.875rem' }}>
            <div style={{ width: '100%', maxWidth: '300px', display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: 'var(--color-text-muted)' }}>Subtotal</span>
              <span>{formatCurrency(order.subtotal_amount || 0)}</span>
            </div>
            <div style={{ width: '100%', maxWidth: '300px', display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: 'var(--color-text-muted)' }}>Shipping</span>
              <span>{formatCurrency(order.shipping_charge || 0)}</span>
            </div>
            <div style={{ width: '100%', maxWidth: '300px', display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--color-border)', paddingTop: '0.5rem', fontSize: '1.125rem', fontWeight: 600, marginTop: '0.5rem' }}>
              <span>Total</span>
              <span>{formatCurrency(order.amount_paise || order.total_amount || 0)}</span>
            </div>
          </div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '2rem', marginBottom: '2rem' }}>
        <div className="surface" style={{ padding: '2rem' }}>
          <h2 style={{ fontSize: '1.125rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Customer Details</h2>
          <div style={{ lineHeight: 1.5, color: 'var(--color-text-muted)' }}>
            <p style={{ fontWeight: 500, color: 'var(--color-text)' }}>{(order.profiles as Record<string, unknown>)?.full_name as string || 'Unknown'}</p>
            <p>{(order.profiles as Record<string, unknown>)?.email as string}</p>
            <p style={{ marginTop: '0.5rem' }}>Phone: {order.phone_snapshot || 'N/A'}</p>
          </div>
        </div>

        <div className="surface" style={{ padding: '2rem' }}>
          <h2 style={{ fontSize: '1.125rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Shipping Address</h2>
          {shippingAddr ? (
            <div style={{ lineHeight: 1.5, color: 'var(--color-text-muted)' }}>
              <p style={{ fontWeight: 500, color: 'var(--color-text)' }}>{shippingAddr.first_name} {shippingAddr.last_name}</p>
              <p>{shippingAddr.line1}</p>
              {shippingAddr.line2 && <p>{shippingAddr.line2}</p>}
              <p>{shippingAddr.city}, {shippingAddr.state} {shippingAddr.postal_code}</p>
              <p>{shippingAddr.country}</p>
            </div>
          ) : (
            <p style={{ color: 'var(--color-text-muted)' }}>Address details unavailable.</p>
          )}
        </div>

        <div className="surface" style={{ padding: '2rem' }}>
          <h2 style={{ fontSize: '1.125rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Payment Info</h2>
          <div style={{ color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
            <p><span style={{ fontWeight: 500, color: 'var(--color-text)' }}>Status:</span> {order.payment_status}</p>
            {order.reconciliation_status === 'required' && (
               <p><span style={{ fontWeight: 500, color: '#92400E' }}>Reconciliation Required</span></p>
            )}
            {order.successful_payment_id && (
              <p><span style={{ fontWeight: 500, color: 'var(--color-text)' }}>Payment ID:</span> {order.successful_payment_id}</p>
            )}
            {order.razorpay_order_id && (
              <p><span style={{ fontWeight: 500, color: 'var(--color-text)' }}>Rzp Order:</span> {order.razorpay_order_id}</p>
            )}
            {order.razorpay_receipt && (
              <p><span style={{ fontWeight: 500, color: 'var(--color-text)' }}>Receipt:</span> {order.razorpay_receipt}</p>
            )}
          </div>
        </div>
      </div>

      <div className="surface" style={{ padding: '2rem' }}>
        <h2 style={{ fontSize: '1.125rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Activity History</h2>
        {(!history || history.length === 0) ? (
          <p style={{ color: 'var(--color-text-muted)' }}>No status updates recorded yet.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
             {history.map(item => (
                <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dashed var(--color-border)', paddingBottom: '0.5rem' }}>
                   <div>
                       <div style={{ fontWeight: 500 }}>Changed from <span style={{ textTransform: 'capitalize' }}>{item.previous_status}</span> to <span style={{ textTransform: 'capitalize' }}>{item.new_status}</span></div>
                       {item.notes && <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>Notes: {item.notes}</div>}
                       <div style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem' }}>By {(item.auth_users as Record<string, unknown>)?.email as string}</div>
                   </div>
                   <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
                       {new Date(item.created_at).toLocaleString()}
                   </div>
                </div>
             ))}
          </div>
        )}
      </div>
    </div>
  );
}

export const instant = false;
