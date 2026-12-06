'use client';

import { useActionState } from 'react';
import { loginAdmin } from '../actions';

const initialState = {
  error: '',
};

export default function LoginForm() {
  const [state, formAction, isPending] = useActionState(loginAdmin, initialState);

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

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <label htmlFor="password" style={{ fontWeight: 500, fontSize: '0.875rem' }}>Password</label>
        <input
          type="password"
          id="password"
          name="password"
          required
          autoComplete="current-password"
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
        {isPending ? 'Signing in...' : 'Sign In'}
      </button>
    </form>
  );
}
