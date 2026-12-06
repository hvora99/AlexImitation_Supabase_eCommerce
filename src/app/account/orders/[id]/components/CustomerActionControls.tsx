'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/utils/supabase/client';

export default function CustomerActionControls({ orderId, status }: { orderId: string, status: string }) {
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const supabase = createClient();

  const handleCancel = async () => {
    if (!reason) {
      setError('Please provide a reason for cancellation.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { error: rpcError } = await supabase.rpc('request_cancellation', {
        p_order_id: orderId,
        p_reason: reason
      });
      if (rpcError) throw new Error(rpcError.message);
      setReason('');
      router.refresh();
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message || 'Failed to cancel order.');
      } else {
        setError('Failed to cancel order.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleReturn = async () => {
    if (!reason) {
      setError('Please provide a reason for the return.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { error: rpcError } = await supabase.rpc('request_return', {
        p_order_id: orderId,
        p_reason: reason
      });
      if (rpcError) throw new Error(rpcError.message);
      setReason('');
      router.refresh();
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message || 'Failed to request return.');
      } else {
        setError('Failed to request return.');
      }
    } finally {
      setLoading(false);
    }
  };

  if (!['pending', 'confirmed', 'processing', 'packed', 'delivered'].includes(status)) {
    return null;
  }

  const isReturn = status === 'delivered';

  return (
    <div className="surface" style={{ marginTop: '2rem', padding: '1.5rem', border: '1px solid var(--border-color)', borderRadius: 'var(--border-radius)' }}>
      <h3 style={{ marginBottom: '1rem' }}>{isReturn ? 'Request Return' : 'Request Cancellation'}</h3>
      {error && <p style={{ color: 'var(--error-color)', marginBottom: '1rem' }}>{error}</p>}
      <textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder={`Reason for ${isReturn ? 'return' : 'cancellation'}...`}
        style={{ width: '100%', minHeight: '80px', marginBottom: '1rem', padding: '0.5rem' }}
        disabled={loading}
      />
      <button
        onClick={isReturn ? handleReturn : handleCancel}
        disabled={loading}
        className="button button-secondary"
      >
        {loading ? 'Submitting...' : 'Submit Request'}
      </button>
    </div>
  );
}
