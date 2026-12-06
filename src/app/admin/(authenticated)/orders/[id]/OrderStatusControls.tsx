'use client';

import { useState } from 'react';
import { updateOrderStatus } from './actions';

export default function OrderStatusControls({ order }: { order: { id: string, status: string, payment_status: string, reconciliation_status: string } }) {
    const [notes, setNotes] = useState('');
    const [loading, setLoading] = useState(false);

    const allowedTransitions: { [key: string]: string[] } = {
        'confirmed': ['processing'],
        'processing': ['packed']
    };

    const currentStatus = order.status;
    const canTransition = allowedTransitions[currentStatus] || [];

    const handleUpdate = async (newStatus: string) => {
        if (!confirm(`Are you sure you want to change status to ${newStatus}?`)) return;

        setLoading(true);
        const res = await updateOrderStatus(order.id, currentStatus, newStatus, notes);
        setLoading(false);
        if (res.error) {
            alert(res.error);
            if ('refresh' in res && res.refresh) {
                window.location.reload();
            }
        } else {
            setNotes('');
        }
    };

    return (
        <div className="surface" style={{ padding: '2rem' }}>
            <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Update Status</h2>

            {order.payment_status !== 'captured' || order.reconciliation_status !== 'none' ? (
                <div style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '1rem', borderRadius: '4px', fontSize: '0.875rem' }}>
                    Order is not eligible for fulfillment transitions (payment not captured or reconciliation required).
                </div>
            ) : canTransition.length === 0 ? (
                <div style={{ color: 'var(--color-text-muted)' }}>
                    No automated fulfillment transitions are available for the current status ({currentStatus}).
                </div>
            ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', maxWidth: '500px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Optional Notes</label>
                        <input
                            type="text"
                            value={notes}
                            onChange={e => setNotes(e.target.value)}
                            placeholder="e.g. Processed via main warehouse"
                            style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }}
                            disabled={loading}
                        />
                    </div>
                    <div style={{ display: 'flex', gap: '1rem' }}>
                        {canTransition.map(status => (
                            <button
                                key={status}
                                onClick={() => handleUpdate(status)}
                                className="btn btn-primary"
                                style={{ textTransform: 'capitalize', opacity: loading ? 0.7 : 1 }}
                                disabled={loading}
                            >
                                Mark as {status}
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
