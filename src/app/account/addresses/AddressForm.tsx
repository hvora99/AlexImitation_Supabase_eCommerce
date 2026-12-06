'use client';

import { useActionState, useEffect, useRef } from 'react';
import { addAddress, editAddress } from './actions';

export default function AddressForm({
  initialData,
  onSuccess,
  onCancel
}: {
  initialData?: Record<string, string>;
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const [state, formAction, isPending] = useActionState(initialData ? editAddress : addAddress, { error: '', success: false } as { error?: string, success?: boolean });
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.success) {
      onSuccess();
    }
  }, [state, onSuccess]);

  return (
    <form ref={formRef} action={formAction} style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: '1rem' }}>
      {state?.error && (
        <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '0.75rem', borderRadius: '4px', fontSize: '0.875rem' }}>
          {state.error}
        </div>
      )}

      {initialData && <input type="hidden" name="id" value={initialData.id} />}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>First Name *</label>
          <input type="text" name="first_name" defaultValue={initialData?.first_name} required style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Last Name *</label>
          <input type="text" name="last_name" defaultValue={initialData?.last_name} required style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Address Line 1 *</label>
        <input type="text" name="line1" defaultValue={initialData?.line1} required style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Address Line 2</label>
        <input type="text" name="line2" defaultValue={initialData?.line2} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>City *</label>
          <input type="text" name="city" defaultValue={initialData?.city} required style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>State/Province</label>
          <input type="text" name="state" defaultValue={initialData?.state} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Postal Code *</label>
          <input type="text" name="postal_code" defaultValue={initialData?.postal_code} required style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Country *</label>
          <input type="text" name="country" defaultValue={initialData?.country || 'India'} required style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
        </div>
      </div>

      <div style={{ display: 'flex', gap: '1rem', marginTop: '1rem' }}>
        <button type="submit" className="btn btn-primary" disabled={isPending}>
          {isPending ? 'Saving...' : 'Save Address'}
        </button>
        <button type="button" onClick={onCancel} className="btn" style={{ backgroundColor: '#F3F4F6', color: '#374151' }}>
          Cancel
        </button>
      </div>
    </form>
  );
}
