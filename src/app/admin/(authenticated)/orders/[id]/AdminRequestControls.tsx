'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/utils/supabase/client';
import { formatCurrency } from '@/lib/format';

interface RequestData {
  id: string;
  status: string;
  reason: string;
}

interface RefundData {
  amount_paise: number;
  status: string;
  reason: string;
}

export default function AdminRequestControls({ cancellationReq, returnReq, refund }: { cancellationReq?: RequestData, returnReq?: RequestData, refund?: RefundData }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [returnCondition, setReturnCondition] = useState('sellable');

  const router = useRouter();
  const supabase = createClient();

  const handleProcessCancellation = async (approve: boolean) => {
    if (!approve && !rejectionReason) {
      setError('Please provide a rejection reason.');
      return;
    }
    if (!cancellationReq) return;
    setLoading(true);
    setError(null);
    try {
      const { error: rpcError } = await supabase.rpc('admin_process_cancellation', {
        p_request_id: cancellationReq.id,
        p_approve: approve,
        p_rejection_reason: rejectionReason,
        p_notes: notes
      });
      if (rpcError) throw new Error(rpcError.message);
      router.refresh();
      setNotes('');
      setRejectionReason('');
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message || 'Failed to process cancellation.');
      } else {
        setError('Failed to process cancellation.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleProcessReturn = async (approve: boolean) => {
    if (!approve && !rejectionReason) {
      setError('Please provide a rejection reason.');
      return;
    }
    if (!returnReq) return;
    setLoading(true);
    setError(null);
    try {
      const { error: rpcError } = await supabase.rpc('admin_process_return_request', {
        p_request_id: returnReq.id,
        p_approve: approve,
        p_rejection_reason: rejectionReason,
        p_notes: notes
      });
      if (rpcError) throw new Error(rpcError.message);
      router.refresh();
      setNotes('');
      setRejectionReason('');
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message || 'Failed to process return.');
      } else {
        setError('Failed to process return.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleReceiveReturn = async () => {
    if (!returnReq) return;
    setLoading(true);
    setError(null);
    try {
      const { error: rpcError } = await supabase.rpc('admin_receive_return', {
        p_request_id: returnReq.id,
        p_condition: returnCondition,
        p_notes: notes
      });
      if (rpcError) throw new Error(rpcError.message);
      router.refresh();
      setNotes('');
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message || 'Failed to receive return.');
      } else {
        setError('Failed to receive return.');
      }
    } finally {
      setLoading(false);
    }
  };

  const hasPendingRequests = cancellationReq?.status === 'pending' || returnReq?.status === 'pending' || returnReq?.status === 'approved';

  if (!hasPendingRequests && !refund) return null;

  return (
    <div className="surface" style={{ padding: '2rem' }}>
      <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>Active Requests</h2>
      {error && <p style={{ color: 'var(--error-color)', marginBottom: '1rem' }}>{error}</p>}

      {cancellationReq && cancellationReq.status === 'pending' && (
        <div style={{ marginBottom: '1.5rem', padding: '1rem', border: '1px solid var(--color-border)', borderRadius: '8px' }}>
          <h3>Cancellation Request</h3>
          <p><strong>Reason:</strong> {cancellationReq.reason}</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '1rem' }}>
            <textarea placeholder="Admin Notes (Internal)" value={notes} onChange={e => setNotes(e.target.value)} disabled={loading} style={{ padding: '0.5rem' }} />
            <textarea placeholder="Rejection Reason (Visible to customer if rejected)" value={rejectionReason} onChange={e => setRejectionReason(e.target.value)} disabled={loading} style={{ padding: '0.5rem' }} />
            <div style={{ display: 'flex', gap: '1rem', marginTop: '0.5rem' }}>
              <button onClick={() => handleProcessCancellation(true)} disabled={loading} className="btn btn-primary" style={{ backgroundColor: '#10B981' }}>Approve</button>
              <button onClick={() => handleProcessCancellation(false)} disabled={loading} className="btn btn-secondary">Reject</button>
            </div>
          </div>
        </div>
      )}

      {returnReq && returnReq.status === 'pending' && (
        <div style={{ marginBottom: '1.5rem', padding: '1rem', border: '1px solid var(--color-border)', borderRadius: '8px' }}>
          <h3>Return Request</h3>
          <p><strong>Reason:</strong> {returnReq.reason}</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '1rem' }}>
            <textarea placeholder="Admin Notes (Internal)" value={notes} onChange={e => setNotes(e.target.value)} disabled={loading} style={{ padding: '0.5rem' }} />
            <textarea placeholder="Rejection Reason (Visible to customer if rejected)" value={rejectionReason} onChange={e => setRejectionReason(e.target.value)} disabled={loading} style={{ padding: '0.5rem' }} />
            <div style={{ display: 'flex', gap: '1rem', marginTop: '0.5rem' }}>
              <button onClick={() => handleProcessReturn(true)} disabled={loading} className="btn btn-primary" style={{ backgroundColor: '#10B981' }}>Approve Return</button>
              <button onClick={() => handleProcessReturn(false)} disabled={loading} className="btn btn-secondary">Reject</button>
            </div>
          </div>
        </div>
      )}

      {returnReq && returnReq.status === 'approved' && (
        <div style={{ marginBottom: '1.5rem', padding: '1rem', border: '1px solid var(--color-border)', borderRadius: '8px' }}>
          <h3>Receive Returned Order</h3>
          <p>Confirm the physical receipt of the complete returned order.</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '1rem' }}>
             <select value={returnCondition} onChange={e => setReturnCondition(e.target.value)} disabled={loading} style={{ padding: '0.5rem' }}>
                 <option value="sellable">Sellable (Restore Inventory)</option>
                 <option value="damaged">Damaged (Do Not Restore)</option>
             </select>
             <textarea placeholder="Admin Notes (Internal)" value={notes} onChange={e => setNotes(e.target.value)} disabled={loading} style={{ padding: '0.5rem' }} />
             <button onClick={handleReceiveReturn} disabled={loading} className="btn btn-primary" style={{ marginTop: '0.5rem' }}>Confirm Full Receipt</button>
          </div>
        </div>
      )}

      {refund && (
        <div style={{ padding: '1rem', border: '1px solid #86EFAC', backgroundColor: '#F0FDF4', borderRadius: '8px' }}>
          <h3 style={{ color: '#166534' }}>Refund Details</h3>
          <p><strong>Amount:</strong> {formatCurrency(Number(refund.amount_paise) / 100)}</p>
          <p><strong>Status:</strong> {refund.status}</p>
          <p><strong>Reason:</strong> {refund.reason}</p>
          {refund.status === 'pending' && (
             <p style={{ marginTop: '0.5rem', fontSize: '0.875rem', color: '#166534' }}>
                * Refund processing is disabled until Phase 14 payment provider integration.
             </p>
          )}
        </div>
      )}
    </div>
  );
}
