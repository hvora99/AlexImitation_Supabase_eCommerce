import { createClient } from '@/utils/supabase/server';
import { formatCurrency } from '@/lib/format';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';
import CustomerActionControls from './components/CustomerActionControls';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> | { id: string } }) {
  const resolvedParams = await params;
  return {
    title: `Order #${resolvedParams.id.split('-')[0]} | Alex Imitation`,
  };
}

export default async function OrderDetailsPage({ params }: { params: Promise<{ id: string }> | { id: string } }) {
  const resolvedParams = await params;
  await connection();

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  const { data: order, error } = await supabase
    .from('orders')
    .select('*')
    .eq('id', resolvedParams.id)
    .eq('profile_id', user.id)
    .single();

  if (error || !order) {
    notFound();
  }

  const { data: items } = await supabase
    .from('order_items')
    .select('*')
    .eq('order_id', order.id);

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
    <div className="surface" style={{ padding: '2rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', marginBottom: '2rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '1.5rem' }}>
        <div>
          <h1 className="section-title" style={{ fontSize: '1.75rem', margin: '0 0 0.5rem 0' }}>Order #{order.id.split('-')[0]}</h1>
          <p style={{ color: 'var(--color-text-muted)' }}>Placed on {new Date(order.created_at).toLocaleString()}</p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ display: 'inline-block', padding: '0.25rem 0.75rem', backgroundColor: '#F3F4F6', borderRadius: '4px', fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.5rem', textTransform: 'capitalize' }}>
            {order.status}
          </div>
        </div>
      </div>

      {shipment && (
          <div style={{ marginBottom: '2rem', padding: '1.5rem', border: '1px solid var(--color-border)', borderRadius: '8px', backgroundColor: '#F9FAFB' }}>
            <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Shipment Tracking</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
               <div>
                   <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Courier</p>
                   <p style={{ fontWeight: 500 }}>{shipment.courier_company}</p>
               </div>
               <div>
                   <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Tracking Number</p>
                   <p style={{ fontWeight: 500 }}>{shipment.tracking_number}</p>
               </div>
               {shipment.estimated_delivery_date && (
               <div>
                   <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Estimated Delivery</p>
                   <p style={{ fontWeight: 500 }}>{new Date(shipment.estimated_delivery_date).toLocaleDateString()}</p>
               </div>
               )}
               {shipment.shipped_at && (
               <div>
                   <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Shipped On</p>
                   <p style={{ fontWeight: 500 }}>{new Date(shipment.shipped_at).toLocaleString()}</p>
               </div>
               )}
               {shipment.delivered_at && (
               <div>
                   <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>Delivered On</p>
                   <p style={{ fontWeight: 500 }}>{new Date(shipment.delivered_at).toLocaleString()}</p>
               </div>
               )}
            </div>
            {shipment.tracking_url && (
                <div style={{ marginTop: '1rem' }}>
                    <a href={shipment.tracking_url} target="_blank" rel="noopener noreferrer" className="btn btn-secondary" style={{ display: 'inline-block' }}>Track Shipment</a>
                </div>
            )}
          </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '2rem', marginBottom: '2rem' }}>
        <div>
          <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Items</h2>
          {(!items || items.length === 0) ? (
            <p style={{ color: 'var(--color-text-muted)' }}>No items found for this order.</p>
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

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '2rem' }}>
        <div>
          <h2 style={{ fontSize: '1.125rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Shipping Address</h2>
          {shippingAddr ? (
            <div style={{ lineHeight: 1.5, color: 'var(--color-text-muted)' }}>
              <p style={{ fontWeight: 500, color: 'var(--color-text)' }}>{shippingAddr.first_name} {shippingAddr.last_name}</p>
              <p>{shippingAddr.line1}</p>
              {shippingAddr.line2 && <p>{shippingAddr.line2}</p>}
              <p>{shippingAddr.city}, {shippingAddr.state} {shippingAddr.postal_code}</p>
              <p>{shippingAddr.country}</p>
              <p style={{ marginTop: '0.5rem' }}>{order.phone_snapshot}</p>
            </div>
          ) : (
            <p style={{ color: 'var(--color-text-muted)' }}>Address details unavailable.</p>
          )}
        </div>

        <div>
          <h2 style={{ fontSize: '1.125rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Payment</h2>
          <div style={{ color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
            <p><span style={{ fontWeight: 500, color: 'var(--color-text)' }}>Status:</span> {order.status === 'paid' || order.status === 'fulfilled' ? 'Paid' : order.status === 'reconciliation_required' ? 'Payment Received (Needs Review)' : 'Pending / Failed'}</p>
            {order.razorpay_payment_id && (
              <p><span style={{ fontWeight: 500, color: 'var(--color-text)' }}>Transaction ID:</span> {order.razorpay_payment_id}</p>
            )}
            {order.razorpay_order_id && (
              <p><span style={{ fontWeight: 500, color: 'var(--color-text)' }}>Razorpay Order:</span> {order.razorpay_order_id}</p>
            )}
          </div>
        </div>
      </div>

      {cancellationReq && (
        <div style={{ marginTop: '2rem', padding: '1.5rem', backgroundColor: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: '8px' }}>
          <h3 style={{ color: '#991B1B', marginBottom: '0.5rem' }}>Cancellation Request ({cancellationReq.status})</h3>
          <p><strong>Reason:</strong> {cancellationReq.reason}</p>
          {cancellationReq.rejection_reason && <p style={{ marginTop: '0.5rem', color: '#B91C1C' }}><strong>Rejection Reason:</strong> {cancellationReq.rejection_reason}</p>}
        </div>
      )}

      {returnReq && (
        <div style={{ marginTop: '2rem', padding: '1.5rem', backgroundColor: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: '8px' }}>
          <h3 style={{ color: '#991B1B', marginBottom: '0.5rem' }}>Return Request ({returnReq.status})</h3>
          <p><strong>Reason:</strong> {returnReq.reason}</p>
          {returnReq.rejection_reason && <p style={{ marginTop: '0.5rem', color: '#B91C1C' }}><strong>Rejection Reason:</strong> {returnReq.rejection_reason}</p>}
          {returnReq.condition && <p style={{ marginTop: '0.5rem' }}><strong>Condition upon receipt:</strong> {returnReq.condition}</p>}
        </div>
      )}

      {refund && (
        <div style={{ marginTop: '2rem', padding: '1.5rem', backgroundColor: '#F0FDF4', border: '1px solid #86EFAC', borderRadius: '8px' }}>
          <h3 style={{ color: '#166534', marginBottom: '0.5rem' }}>Refund Status: {refund.status}</h3>
          <p><strong>Amount:</strong> {formatCurrency(Number(refund.amount_paise) / 100)}</p>
        </div>
      )}

      {(!cancellationReq || cancellationReq.status === 'rejected') && (!returnReq || returnReq.status === 'rejected') && (
        <CustomerActionControls orderId={order.id} status={order.status} />
      )}

      <div style={{ marginTop: '2rem' }}>
        <Link href="/account/orders" style={{ color: 'var(--color-primary-dark)', fontWeight: 500 }}>&larr; Back to all orders</Link>
      </div>
    </div>
  );
}

export const instant = false;
