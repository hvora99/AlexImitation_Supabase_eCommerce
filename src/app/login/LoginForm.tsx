'use client';

import { useActionState, useState } from 'react';
import { loginCustomer } from './actions';
import Link from 'next/link';

const EyeIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
);

const EyeOffIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>
);

const initialState = {
  error: '',
};

export default function LoginForm({ nextUrl = '/account' }: { nextUrl?: string }) {
  const [state, formAction, isPending] = useActionState(loginCustomer, initialState);
  const [showPassword, setShowPassword] = useState(false);

  return (
    <form action={formAction} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <input type="hidden" name="nextUrl" value={nextUrl} />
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
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <label htmlFor="password" style={{ fontWeight: 500, fontSize: '0.875rem' }}>Password</label>
          <Link href="/login/forgot-password" style={{ fontSize: '0.75rem', color: 'var(--color-primary-dark)', fontWeight: 500 }}>
            Forgot password?
          </Link>
        </div>
        <div style={{ position: 'relative' }}>
          <input
            type={showPassword ? "text" : "password"}
            id="password"
            name="password"
            required
            autoComplete="current-password"
            style={{
              width: '100%',
              padding: '0.75rem',
              paddingRight: '2.5rem',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--border-radius)',
              fontFamily: 'inherit',
              boxSizing: 'border-box'
            }}
          />
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            style={{
              position: 'absolute',
              right: '0.75rem',
              top: '50%',
              transform: 'translateY(-50%)',
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--color-text-muted)'
            }}
            aria-label={showPassword ? "Hide password" : "Show password"}
          >
            {showPassword ? <EyeOffIcon /> : <EyeIcon />}
          </button>
        </div>
      </div>

      <button
        type="submit"
        className="btn btn-primary"
        disabled={isPending}
        style={{ marginTop: '0.5rem', width: '100%', opacity: isPending ? 0.7 : 1 }}
      >
        {isPending ? 'Signing in...' : 'Sign In'}
      </button>

      <div className="text-center" style={{ marginTop: '1rem', fontSize: '0.875rem' }}>
        Don&apos;t have an account? <Link href="/signup" style={{ color: 'var(--color-primary-dark)', fontWeight: 500 }}>Sign Up</Link>
      </div>
    </form>
  );
}
