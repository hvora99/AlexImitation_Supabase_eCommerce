'use client';

import { useActionState } from 'react';
import { updateProfile } from './actions';

const initialState: { error?: string, success?: string } = {
  error: '',
  success: '',
};

export default function ProfileForm({ initialName, email }: { initialName: string, email: string }) {
  const [state, formAction, isPending] = useActionState(updateProfile, initialState);

  return (
    <form action={formAction} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', maxWidth: '500px' }}>
      {state?.error && (
        <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '0.75rem', borderRadius: '4px', fontSize: '0.875rem' }}>
          {state.error}
        </div>
      )}
      {state?.success && (
        <div style={{ backgroundColor: '#D1FAE5', color: '#065F46', padding: '0.75rem', borderRadius: '4px', fontSize: '0.875rem' }}>
          {state.success}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <label htmlFor="email" style={{ fontWeight: 500, fontSize: '0.875rem' }}>Email Address</label>
        <input
          type="email"
          id="email"
          name="email"
          value={email}
          disabled
          style={{
            padding: '0.75rem',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--border-radius)',
            fontFamily: 'inherit',
            backgroundColor: '#F3F4F6',
            color: '#6B7280',
            cursor: 'not-allowed'
          }}
        />
        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Email address cannot be changed.</span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <label htmlFor="name" style={{ fontWeight: 500, fontSize: '0.875rem' }}>Full Name</label>
        <input
          type="text"
          id="name"
          name="name"
          defaultValue={initialName}
          required
          style={{
            padding: '0.75rem',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--border-radius)',
            fontFamily: 'inherit',
          }}
        />
      </div>

      <button
        type="submit"
        className="btn btn-primary"
        disabled={isPending}
        style={{ marginTop: '0.5rem', width: 'max-content', opacity: isPending ? 0.7 : 1 }}
      >
        {isPending ? 'Saving...' : 'Save Changes'}
      </button>
    </form>
  );
}
