'use client';

import { useState } from 'react';
import { createShipment, updateShipmentDetails, markOrderDelivered } from './actions';

export default function ShipmentControls({ order, shipment }: { order: { id: string, status: string }, shipment: Record<string, unknown> | null }) {
    const [loading, setLoading] = useState(false);

    if (order.status === 'packed' && !shipment) {
        return (
            <div className="surface" style={{ padding: '2rem' }}>
                <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Create Shipment</h2>
                <form
                    onSubmit={async (e) => {
                        e.preventDefault();
                        if (!confirm('Mark this order as shipped?')) return;
                        setLoading(true);
                        const formData = new FormData(e.currentTarget);
                        const res = await createShipment(order.id, order.status, formData);
                        setLoading(false);
                        if (res.error) {
                            alert(res.error);
                            if (res.refresh) window.location.reload();
                        }
                    }}
                    style={{ display: 'flex', flexDirection: 'column', gap: '1rem', maxWidth: '500px' }}
                >
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Courier Company *</label>
                            <input type="text" name="courier_company" required style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} disabled={loading} />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Tracking Number *</label>
                            <input type="text" name="tracking_number" required style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} disabled={loading} />
                        </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Tracking URL</label>
                        <input type="url" name="tracking_url" placeholder="https://" style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} disabled={loading} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Estimated Delivery Date</label>
                        <input type="date" name="estimated_delivery_date" style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} disabled={loading} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Internal Notes</label>
                        <input type="text" name="notes" placeholder="Optional" style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} disabled={loading} />
                    </div>
                    <button type="submit" className="btn btn-primary" style={{ width: 'max-content', opacity: loading ? 0.7 : 1 }} disabled={loading}>
                        Mark as Shipped
                    </button>
                </form>
            </div>
        );
    }

    if ((order.status === 'shipped' || order.status === 'delivered') && shipment) {
        return (
            <div className="surface" style={{ padding: '2rem' }}>
                <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Shipment Details</h2>

                <form
                    onSubmit={async (e) => {
                        e.preventDefault();
                        if (!confirm('Update tracking details?')) return;
                        setLoading(true);
                        const formData = new FormData(e.currentTarget);
                        const res = await updateShipmentDetails(order.id, order.status, formData);
                        setLoading(false);
                        if (res.error) {
                            alert(res.error);
                            if (res.refresh) window.location.reload();
                        } else {
                            alert('Tracking details updated.');
                        }
                    }}
                    style={{ display: 'flex', flexDirection: 'column', gap: '1rem', maxWidth: '500px', marginBottom: '2rem' }}
                >
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Courier Company *</label>
                            <input type="text" name="courier_company" defaultValue={shipment.courier_company as string} required style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} disabled={loading} />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Tracking Number *</label>
                            <input type="text" name="tracking_number" defaultValue={shipment.tracking_number as string} required style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} disabled={loading} />
                        </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Tracking URL</label>
                        <input type="url" name="tracking_url" defaultValue={shipment.tracking_url as string} placeholder="https://" style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} disabled={loading} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Estimated Delivery Date</label>
                        <input type="date" name="estimated_delivery_date" defaultValue={shipment.estimated_delivery_date ? new Date(shipment.estimated_delivery_date as string).toISOString().split('T')[0] : ''} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} disabled={loading} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Internal Notes</label>
                        <input type="text" name="notes" placeholder="Optional" style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} disabled={loading} />
                    </div>
                    <button type="submit" className="btn btn-secondary" style={{ width: 'max-content', opacity: loading ? 0.7 : 1 }} disabled={loading}>
                        Update Details
                    </button>
                </form>

                {order.status === 'shipped' && (
                    <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '1.5rem' }}>
                        <h3 style={{ fontSize: '1rem', marginBottom: '1rem' }}>Mark as Delivered</h3>
                        <form
                            onSubmit={async (e) => {
                                e.preventDefault();
                                if (!confirm('Mark this order as delivered?')) return;
                                setLoading(true);
                                const formData = new FormData(e.currentTarget);
                                const res = await markOrderDelivered(order.id, order.status, formData);
                                setLoading(false);
                                if (res.error) {
                                    alert(res.error);
                                    if (res.refresh) window.location.reload();
                                }
                            }}
                            style={{ display: 'flex', flexDirection: 'column', gap: '1rem', maxWidth: '500px' }}
                        >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Optional Notes</label>
                                <input type="text" name="notes" placeholder="e.g. Left at front door" style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} disabled={loading} />
                            </div>
                            <button type="submit" className="btn btn-primary" style={{ width: 'max-content', opacity: loading ? 0.7 : 1 }} disabled={loading}>
                                Mark as Delivered
                            </button>
                        </form>
                    </div>
                )}
            </div>
        );
    }

    return null;
}
