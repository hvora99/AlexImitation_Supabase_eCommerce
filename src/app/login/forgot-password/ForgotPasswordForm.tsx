'use client';

import { useActionState } from 'react';
import { requestPasswordReset } from './actions';
import Link from 'next/link';

const initialState: { error?: string; success?: string } = {};

export default function ForgotPasswordForm() {
  const [state, formAction, isPending] = useActionState(requestPasswordReset, initialState);

  if (state?.success) {
    return (
      <div className="text-center">
        <div style={{ backgroundColor: '#D1FAE5', color: '#065F46', padding: '1rem', borderRadius: '4px', marginBottom: '1.5rem' }}>
          {state.success}
        </div>
        <Link href="/login" className="btn btn-secondary">
          Return to Login
        </Link>
      </div>
    );
  }

  return (
    <form action={formAction} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {state?.error && (
        <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '0.75rem', borderRadius: '4px', fontSize: '0.875rem' }}>
          {state.error}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <label htmlFor="email" style={{ fontWeight: 500, fontSize: '0.875rem' }}>Email Address</label>
        <input
          type="email"
          id="email"
          name="email"
          required
          autoComplete="email"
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
        style={{ marginTop: '0.5rem', width: '100%', opacity: isPending ? 0.7 : 1 }}
      >
        {isPending ? 'Sending link...' : 'Send Reset Link'}
      </button>

      <div className="text-center" style={{ marginTop: '1rem', fontSize: '0.875rem' }}>
        Remember your password? <Link href="/login" style={{ color: 'var(--color-primary-dark)', fontWeight: 500 }}>Sign In</Link>
      </div>
    </form>
  );
}
